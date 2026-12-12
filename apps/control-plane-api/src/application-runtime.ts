/**
 * DB-backed adapters for `@axyron/application` ports.
 *
 * The domain entities (`Goal`, `Plan`, `Task`, `Evidence`, `ApprovalRequest`) are
 * mapped onto the existing `@axyron/db` row model. No schema change is required:
 * fields that have no column (goal version/risk level, task success criteria)
 * are persisted inside the existing JSON columns under a reserved namespace.
 */
import {
  DomainError,
  newId,
  nowIso,
  payloadHash,
  type ApprovalRequest,
  type Evidence,
  type Goal,
  type OutboxEventRecord,
  type Plan,
  type SuccessCriterion,
  type Task,
} from "@axyron/domain";
import { evaluatePolicy } from "@axyron/security";
import type {
  ApprovalRepositoryPort,
  ClockPort,
  EvidenceRepositoryPort,
  GoalRepositoryPort,
  IdPort,
  OutboxPort,
  PlanRepositoryPort,
  PolicyPort,
  TaskRepositoryPort,
  UnitOfWorkPort,
} from "@axyron/application";
import type { ApprovalRequestRecord, ApprovalStore } from "@axyron/security";
import {
  createGoal,
  createPlan,
  createTask,
  enqueueOutboxEvent,
  getApprovalRequestById,
  getGoalById,
  getPlanById,
  getTaskById,
  insertApprovalRequest,
  insertEvidence,
  jsonParam,
  listEvidenceBySubject,
  listPlansByGoal,
  listTasksByGoal,
  listTasksByPlan,
  ph,
  saveApprovalDecisionAndUpdateRequest,
  setGoalCurrentPlan,
  updateApprovalRequestStatus,
  updatePlanStatus,
  updateTaskStatus,
  type AnyDb,
  type ApprovalRequestRow,
  type ApprovalRequestStatus,
  type DbLike,
  type EvidenceRow,
  type GoalRow,
  type PlanRow,
  type TaskRow,
  type TxClient,
} from "@axyron/db";

const GOAL_META_KEY = "_application";

export type ApplicationActorType = "human" | "agent" | "system" | "policy";
export type ApplicationRiskLevel = "low" | "medium" | "high";

export interface ApplicationActorContext {
  tenantId: string;
  actorId: string;
  actorType: ApplicationActorType;
  /** Action persisted in approval_requests.action_type (request-scoped). */
  approvalAction?: string;
  /** Risk level persisted in approval_requests.risk_level (request-scoped). */
  approvalRiskLevel?: ApplicationRiskLevel;
}

export interface DbApplicationPorts {
  goals: GoalRepositoryPort;
  plans: PlanRepositoryPort;
  tasks: TaskRepositoryPort;
  evidence: EvidenceRepositoryPort;
  approvals: ApprovalRepositoryPort;
  policy: PolicyPort;
  outbox: OutboxPort;
  clock: ClockPort;
  ids: IdPort;
  uow: UnitOfWorkPort;
}

// ---------------------------------------------------------------------------
// Unit of work
// ---------------------------------------------------------------------------

/**
 * Runs use-case work inside one DB transaction. Port adapters query through
 * `client()` so every read/write joins the same transaction (works for both
 * sqlite and pg). Nested `run()` calls join the outer transaction.
 */
class DbUnitOfWork implements UnitOfWorkPort {
  private readonly db: AnyDb;
  private current: TxClient | null = null;

  constructor(db: AnyDb) {
    this.db = db;
  }

  client(): DbLike {
    return this.current ?? this.db;
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.current) return fn();
    return this.db.transaction(async (tx) => {
      this.current = tx;
      try {
        return await fn();
      } finally {
        this.current = null;
      }
    });
  }
}

// ---------------------------------------------------------------------------
// Goal repository
// ---------------------------------------------------------------------------

interface GoalMeta {
  version: number;
  riskLevel: ApplicationRiskLevel;
}

function readGoalMeta(constraints: Record<string, unknown>): GoalMeta {
  const raw = constraints[GOAL_META_KEY];
  const obj = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const version = typeof obj["version"] === "number" && Number.isFinite(obj["version"]) ? obj["version"] : 1;
  const risk = obj["risk_level"];
  const riskLevel: ApplicationRiskLevel = risk === "medium" || risk === "high" ? risk : "low";
  return { version, riskLevel };
}

function goalFromRow(row: GoalRow): Goal {
  const meta = readGoalMeta(row.constraints);
  return {
    tenant_id: row.tenant_id,
    goal_id: row.id,
    title: row.title,
    description: row.objective,
    status: row.status,
    priority: row.priority,
    risk_level: meta.riskLevel,
    success_criteria: Array.isArray(row.success_criteria) ? (row.success_criteria as SuccessCriterion[]) : [],
    created_by: row.requested_by ?? "system",
    created_at: row.created_at,
    updated_at: row.updated_at,
    version: meta.version,
    ...(row.completed_at !== null ? { completed_at: row.completed_at } : {}),
  };
}

class DbGoalRepository implements GoalRepositoryPort {
  private readonly uow: DbUnitOfWork;

  constructor(uow: DbUnitOfWork) {
    this.uow = uow;
  }

  async getById(tenantId: string, goalId: string): Promise<Goal | null> {
    const row = await getGoalById(this.uow.client(), tenantId, goalId);
    return row ? goalFromRow(row) : null;
  }

  async save(goal: Goal): Promise<void> {
    const db = this.uow.client();
    const existing = await getGoalById(db, goal.tenant_id, goal.goal_id);
    const constraints: Record<string, unknown> = {
      ...(existing?.constraints ?? {}),
      [GOAL_META_KEY]: { version: goal.version, risk_level: goal.risk_level },
    };
    if (existing) {
      await db.query(
        `UPDATE goals SET title = ${ph(db.kind, 1)}, objective = ${ph(db.kind, 2)}, status = ${ph(db.kind, 3)},
         priority = ${ph(db.kind, 4)}, success_criteria_json = ${ph(db.kind, 5)}, constraints_json = ${ph(db.kind, 6)},
         updated_at = ${ph(db.kind, 7)}, completed_at = ${ph(db.kind, 8)}
         WHERE tenant_id = ${ph(db.kind, 9)} AND id = ${ph(db.kind, 10)}`,
        [
          goal.title,
          goal.description ?? existing.objective,
          goal.status,
          goal.priority,
          jsonParam(goal.success_criteria),
          jsonParam(constraints),
          goal.updated_at,
          goal.completed_at ?? existing.completed_at,
          goal.tenant_id,
          goal.goal_id,
        ],
      );
      return;
    }
    await createGoal(db, {
      id: goal.goal_id,
      tenantId: goal.tenant_id,
      title: goal.title,
      objective: goal.description ?? goal.title,
      status: goal.status,
      priority: goal.priority,
      successCriteria: goal.success_criteria,
      constraints,
      requestedBy: goal.created_by,
    });
  }
}

// ---------------------------------------------------------------------------
// Plan repository
// ---------------------------------------------------------------------------

function planFromRow(row: PlanRow): Plan {
  return {
    tenant_id: row.tenant_id,
    plan_id: row.id,
    goal_id: row.goal_id,
    version: row.version,
    status: row.status,
    summary: row.rationale,
    created_by: row.created_by_id,
    created_at: row.created_at,
    updated_at: row.created_at,
  };
}

class DbPlanRepository implements PlanRepositoryPort {
  private readonly uow: DbUnitOfWork;

  constructor(uow: DbUnitOfWork) {
    this.uow = uow;
  }

  async getById(tenantId: string, planId: string): Promise<Plan | null> {
    const row = await getPlanById(this.uow.client(), tenantId, planId);
    return row ? planFromRow(row) : null;
  }

  async listByGoal(tenantId: string, goalId: string): Promise<Plan[]> {
    const rows = await listPlansByGoal(this.uow.client(), tenantId, goalId);
    return rows.map(planFromRow);
  }

  async save(plan: Plan): Promise<void> {
    const db = this.uow.client();
    const existing = await getPlanById(db, plan.tenant_id, plan.plan_id);
    if (existing) {
      await updatePlanStatus(db, plan.tenant_id, plan.plan_id, plan.status);
      await db.query(
        `UPDATE plans SET rationale = ${ph(db.kind, 1)} WHERE tenant_id = ${ph(db.kind, 2)} AND id = ${ph(db.kind, 3)}`,
        [plan.summary ?? existing.rationale, plan.tenant_id, plan.plan_id],
      );
    } else {
      await createPlan(db, {
        id: plan.plan_id,
        tenantId: plan.tenant_id,
        goalId: plan.goal_id,
        version: plan.version,
        status: plan.status,
        trigger: plan.version === 1 ? "initial" : "replan",
        rationale: plan.summary ?? "Plan",
        riskLevel: "low",
        createdByType: "human",
        createdById: plan.created_by,
      });
    }
    if (plan.status === "active") {
      await setGoalCurrentPlan(db, plan.tenant_id, plan.goal_id, plan.plan_id);
    }
  }
}

// ---------------------------------------------------------------------------
// Task repository
// ---------------------------------------------------------------------------

function taskFromRow(row: TaskRow): Task {
  const policyContext = row.policy_context;
  const criteria = Array.isArray(policyContext["success_criteria"])
    ? (policyContext["success_criteria"] as SuccessCriterion[])
    : [];
  const risk = policyContext["risk_level"];
  const riskLevel: ApplicationRiskLevel = risk === "medium" || risk === "high" ? risk : "low";
  const createdBy = typeof policyContext["created_by"] === "string" ? policyContext["created_by"] : "system";
  const version = typeof policyContext["version"] === "number" ? policyContext["version"] : 1;
  return {
    tenant_id: row.tenant_id,
    task_id: row.id,
    plan_id: row.plan_id,
    goal_id: row.goal_id,
    title: row.title,
    description: row.description,
    status: row.status,
    priority: row.priority,
    risk_level: riskLevel,
    success_criteria: criteria,
    ...(row.assigned_worker_id !== null ? { assigned_agent_id: row.assigned_worker_id } : {}),
    created_by: createdBy,
    created_at: row.created_at,
    updated_at: row.updated_at,
    version,
  };
}

class DbTaskRepository implements TaskRepositoryPort {
  private readonly uow: DbUnitOfWork;

  constructor(uow: DbUnitOfWork) {
    this.uow = uow;
  }

  async getById(tenantId: string, taskId: string): Promise<Task | null> {
    const row = await getTaskById(this.uow.client(), tenantId, taskId);
    return row ? taskFromRow(row) : null;
  }

  async listByPlan(tenantId: string, planId: string): Promise<Task[]> {
    const rows = await listTasksByPlan(this.uow.client(), tenantId, planId);
    return rows.map(taskFromRow);
  }

  async listByGoal(tenantId: string, goalId: string): Promise<Task[]> {
    const rows = await listTasksByGoal(this.uow.client(), tenantId, goalId);
    return rows.map(taskFromRow);
  }

  async save(task: Task): Promise<void> {
    const db = this.uow.client();
    const existing = await getTaskById(db, task.tenant_id, task.task_id);
    const policyContext: Record<string, unknown> = {
      ...(existing?.policy_context ?? {}),
      success_criteria: task.success_criteria,
      risk_level: task.risk_level,
      created_by: task.created_by,
      version: task.version,
    };
    if (existing) {
      await updateTaskStatus(db, task.tenant_id, task.task_id, task.status);
      await db.query(
        `UPDATE tasks SET policy_context_json = ${ph(db.kind, 1)} WHERE tenant_id = ${ph(db.kind, 2)} AND id = ${ph(db.kind, 3)}`,
        [jsonParam(policyContext), task.tenant_id, task.task_id],
      );
      return;
    }
    await createTask(db, {
      id: task.task_id,
      tenantId: task.tenant_id,
      goalId: task.goal_id,
      planId: task.plan_id,
      title: task.title,
      description: task.description ?? "",
      status: task.status,
      priority: task.priority,
      policyContext,
      idempotencyKey: `task:${task.task_id}`,
    });
  }
}

// ---------------------------------------------------------------------------
// Evidence repository
// ---------------------------------------------------------------------------

function evidenceFromRow(row: EvidenceRow): Evidence {
  return {
    tenant_id: row.tenant_id,
    evidence_id: row.id,
    ...(row.subject_type === "task" ? { task_id: row.subject_id } : {}),
    ...(row.subject_type === "goal" ? { goal_id: row.subject_id } : {}),
    kind: row.kind as Evidence["kind"],
    source: row.uri_ref,
    payload: row.metadata,
    created_by: row.producer_id,
    created_at: row.created_at,
  };
}

class DbEvidenceRepository implements EvidenceRepositoryPort {
  private readonly uow: DbUnitOfWork;

  constructor(uow: DbUnitOfWork) {
    this.uow = uow;
  }

  async listByTask(tenantId: string, taskId: string): Promise<Evidence[]> {
    const rows = await listEvidenceBySubject(this.uow.client(), tenantId, "task", taskId);
    return rows.map(evidenceFromRow);
  }

  async listByGoal(tenantId: string, goalId: string): Promise<Evidence[]> {
    const rows = await listEvidenceBySubject(this.uow.client(), tenantId, "goal", goalId);
    return rows.map(evidenceFromRow);
  }

  async save(evidence: Evidence): Promise<void> {
    const subjectType = evidence.task_id ? "task" : evidence.goal_id ? "goal" : null;
    const subjectId = evidence.task_id ?? evidence.goal_id;
    if (!subjectType || !subjectId) {
      throw new DomainError("VALIDATION_ERROR", "evidence requires task_id or goal_id", 400);
    }
    await insertEvidence(this.uow.client(), {
      id: evidence.evidence_id,
      tenantId: evidence.tenant_id,
      subjectType,
      subjectId,
      kind: evidence.kind,
      uriRef: evidence.source,
      contentHash: payloadHash(evidence.payload),
      producerType: "application",
      producerId: evidence.created_by,
      metadata: evidence.payload,
      createdAt: evidence.created_at,
    });
  }
}

// ---------------------------------------------------------------------------
// Approval repository
// ---------------------------------------------------------------------------

function approvalPayload(row: ApprovalRequestRow): Record<string, unknown> {
  return row.payload && typeof row.payload === "object" && !Array.isArray(row.payload)
    ? (row.payload as Record<string, unknown>)
    : {};
}

function approvalFromRow(row: ApprovalRequestRow): ApprovalRequest {
  const payload = approvalPayload(row);
  const reason = typeof payload["reason"] === "string" ? payload["reason"] : "";
  const decidedBy = typeof payload["decided_by"] === "string" ? payload["decided_by"] : undefined;
  const decisionReason = typeof payload["decision_reason"] === "string" ? payload["decision_reason"] : undefined;
  const updatedAt = typeof payload["updated_at"] === "string" ? payload["updated_at"] : row.created_at;
  return {
    tenant_id: row.tenant_id,
    approval_request_id: row.id,
    ...(row.subject_type === "goal" ? { goal_id: row.subject_id } : {}),
    ...(row.subject_type === "task" ? { task_id: row.subject_id } : {}),
    status: row.status,
    reason,
    requested_by: row.requested_by,
    ...(decidedBy !== undefined ? { decided_by: decidedBy } : {}),
    ...(decisionReason !== undefined ? { decision_reason: decisionReason } : {}),
    created_at: row.created_at,
    updated_at: updatedAt,
  };
}

function approvalPayloadHash(row: {
  tenantId: string;
  subjectType: string;
  subjectId: string;
  actionType: string;
  reason: string;
  requestedBy: string;
  expiresAt: string | null;
}): string {
  return payloadHash({
    tenant_id: row.tenantId,
    subject_type: row.subjectType,
    subject_id: row.subjectId,
    action_type: row.actionType,
    reason: row.reason,
    requested_by: row.requestedBy,
    expires_at: row.expiresAt,
  });
}

class DbApprovalRepository implements ApprovalRepositoryPort {
  private readonly uow: DbUnitOfWork;
  private readonly action: string;
  private readonly riskLevel: ApplicationRiskLevel;

  constructor(uow: DbUnitOfWork, options: { action: string; riskLevel: ApplicationRiskLevel }) {
    this.uow = uow;
    this.action = options.action;
    this.riskLevel = options.riskLevel;
  }

  async getById(tenantId: string, approvalRequestId: string): Promise<ApprovalRequest | null> {
    const row = await getApprovalRequestById(this.uow.client(), tenantId, approvalRequestId);
    return row ? approvalFromRow(row) : null;
  }

  async save(request: ApprovalRequest): Promise<void> {
    const db = this.uow.client();
    const existing = await getApprovalRequestById(db, request.tenant_id, request.approval_request_id);
    if (existing) {
      await updateApprovalRequestStatus(db, {
        tenantId: request.tenant_id,
        id: request.approval_request_id,
        status: request.status as ApprovalRequestStatus,
      });
      return;
    }
    const subjectType = request.task_id ? "task" : request.goal_id ? "goal" : null;
    const subjectId = request.task_id ?? request.goal_id;
    if (!subjectType || !subjectId) {
      throw new DomainError("VALIDATION_ERROR", "approval request requires goal_id or task_id", 400);
    }
    await insertApprovalRequest(db, {
      id: request.approval_request_id,
      tenantId: request.tenant_id,
      subjectType,
      subjectId,
      actionType: this.action,
      payloadHash: approvalPayloadHash({
        tenantId: request.tenant_id,
        subjectType,
        subjectId,
        actionType: this.action,
        reason: request.reason,
        requestedBy: request.requested_by,
        expiresAt: request.expires_at ?? null,
      }),
      payload: {
        reason: request.reason,
        ...(request.goal_id !== undefined ? { goal_id: request.goal_id } : {}),
        ...(request.task_id !== undefined ? { task_id: request.task_id } : {}),
        updated_at: request.updated_at,
      },
      riskLevel: this.riskLevel,
      requestedBy: request.requested_by,
      status: request.status as ApprovalRequestStatus,
      expiresAt: request.expires_at ?? null,
      createdAt: request.created_at,
    });
  }
}

// ---------------------------------------------------------------------------
// Outbox / clock / ids / policy
// ---------------------------------------------------------------------------

class DbOutbox implements OutboxPort {
  private readonly uow: DbUnitOfWork;

  constructor(uow: DbUnitOfWork) {
    this.uow = uow;
  }

  async append(events: OutboxEventRecord[]): Promise<void> {
    const db = this.uow.client();
    for (const event of events) {
      await enqueueOutboxEvent(db, {
        id: event.outbox_event_id,
        tenantId: event.tenant_id,
        eventType: event.event_type,
        schemaVersion: "1.0",
        occurredAt: event.occurred_at,
        producer: event.producer,
        correlationId: event.correlation_id ?? "",
        causationId: event.causation_id ?? null,
        idempotencyKey: event.outbox_event_id,
        subjectType: event.subject_kind,
        subjectId: event.subject_id,
        payload:
          event.payload && typeof event.payload === "object" && !Array.isArray(event.payload)
            ? (event.payload as Record<string, unknown>)
            : { value: event.payload },
      });
    }
  }
}

const systemClock: ClockPort = { nowIso: () => nowIso() };
const uuidIds: IdPort = { newId: (prefix: string) => newId(prefix) };

class DbPolicy implements PolicyPort {
  private readonly auth: { tenantId: string; actorId: string; actorType: ApplicationActorType };

  constructor(auth: { tenantId: string; actorId: string; actorType: ApplicationActorType }) {
    this.auth = auth;
  }

  async requiresApproval(input: {
    tenant_id: string;
    action: string;
    risk_level: ApplicationRiskLevel;
    entity_kind: "goal" | "plan" | "task";
    entity_id: string;
  }): Promise<string | null> {
    const evaluation = evaluatePolicy(
      {
        type: input.action,
        tenantId: input.tenant_id,
        riskLevel: input.risk_level,
        resource: `${input.entity_kind}:${input.entity_id}`,
      },
      {
        auth: {
          tenantId: this.auth.tenantId,
          actorId: this.auth.actorId,
          actorType: this.auth.actorType,
        },
        channel: "internal",
      },
    );
    if (evaluation.decision === "deny") {
      throw new DomainError("FORBIDDEN", evaluation.reasons.join("; ") || "Action denied by policy", 403);
    }
    if (!evaluation.requiresApproval) return null;
    return evaluation.reasons.join("; ") || "approval required by policy";
  }
}

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

export function createDbApplicationPorts(db: AnyDb, ctx: ApplicationActorContext): DbApplicationPorts {
  const uow = new DbUnitOfWork(db);
  return {
    goals: new DbGoalRepository(uow),
    plans: new DbPlanRepository(uow),
    tasks: new DbTaskRepository(uow),
    evidence: new DbEvidenceRepository(uow),
    approvals: new DbApprovalRepository(uow, {
      action: ctx.approvalAction ?? "approval.request",
      riskLevel: ctx.approvalRiskLevel ?? "medium",
    }),
    policy: new DbPolicy({ tenantId: ctx.tenantId, actorId: ctx.actorId, actorType: ctx.actorType }),
    outbox: new DbOutbox(uow),
    clock: systemClock,
    ids: uuidIds,
    uow,
  };
}

// ---------------------------------------------------------------------------
// Security ApprovalStore adapter (decision flow)
// ---------------------------------------------------------------------------

function approvalRecordFromRow(row: ApprovalRequestRow): ApprovalRequestRecord {
  const payload = approvalPayload(row);
  const reason = typeof payload["reason"] === "string" ? payload["reason"] : null;
  return {
    id: row.id,
    tenantId: row.tenant_id,
    subjectType: row.subject_type,
    subjectId: row.subject_id,
    actionType: row.action_type,
    payloadHash: row.payload_hash,
    payload: row.payload,
    riskLevel: row.risk_level,
    requestedBy: row.requested_by,
    status: row.status,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    reason,
  };
}

/** ApprovalStore backed by approval_requests / approval_decisions. */
export function createDbApprovalStore(db: AnyDb): ApprovalStore {
  return {
    async getRequest(tenantId: string, requestId: string): Promise<ApprovalRequestRecord | null> {
      const row = await getApprovalRequestById(db, tenantId, requestId);
      return row ? approvalRecordFromRow(row) : null;
    },
    async saveRequest(request: ApprovalRequestRecord): Promise<void> {
      const existing = await getApprovalRequestById(db, request.tenantId, request.id);
      if (existing) {
        await updateApprovalRequestStatus(db, {
          tenantId: request.tenantId,
          id: request.id,
          status: request.status as ApprovalRequestStatus,
        });
        return;
      }
      await insertApprovalRequest(db, {
        id: request.id,
        tenantId: request.tenantId,
        subjectType: request.subjectType,
        subjectId: request.subjectId,
        actionType: request.actionType,
        payloadHash: request.payloadHash,
        payload: request.payload,
        riskLevel: request.riskLevel,
        requestedBy: request.requestedBy,
        status: request.status as ApprovalRequestStatus,
        expiresAt: request.expiresAt,
        createdAt: request.createdAt,
      });
    },
    async saveDecisionAndUpdateRequest(decision, request): Promise<void> {
      await saveApprovalDecisionAndUpdateRequest(db, {
        tenantId: decision.tenantId,
        requestId: decision.approvalRequestId,
        nextStatus: request.status as ApprovalRequestStatus,
        decision: {
          id: decision.id,
          tenantId: decision.tenantId,
          approvalRequestId: decision.approvalRequestId,
          actorId: decision.actorId,
          decision: decision.decision,
          reason: decision.reason,
          payloadHash: decision.payloadHash,
          createdAt: decision.createdAt,
        },
      });
    },
  };
}
