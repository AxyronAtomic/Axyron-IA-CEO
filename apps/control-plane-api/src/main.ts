import http from "node:http";
import { randomUUID } from "node:crypto";
import { loadConfig, type AppConfig } from "@axyron/config";
import { createLogger } from "@axyron/observability";
import {
  DomainError,
  assertGoalTransition,
  assertPlanTransition,
  assertTaskTransition,
  canTransitionTask,
  assertTenantId,
  newId,
  nowIso,
  payloadHash,
  validateSuccessCriteria,
  type GoalStatus,
  type PlanStatus,
  type TaskStatus,
} from "@axyron/domain";
import {
  createPlanForGoal,
  evaluateGoal,
  evaluateTask,
  replanGoal,
  requestApproval,
} from "@axyron/application";
import {
  type AnyDb,
  type DbClient,
  type TxClient,
  type EvidenceRow,
  type GoalRow,
  type PlanRow,
  type TaskRow,
  createTenant,
  enqueueOutboxEvent,
  getApprovalRequestById,
  getGoalById,
  getIdempotencyKey,
  getNextPlanVersion,
  getPlanById,
  getTaskById,
  getTaskByIdempotencyKey,
  recordTaskAttempt,
  setTaskLease,
  releaseTaskLease,
  getTenantById,
  insertAuditEvent,
  insertDecision,
  insertEvidence,
  createGoal,
  insertIdempotencyKey,
  createPlan,
  createTask,
  listAuditEventsByTenant,
  listEvidenceBySubject,
  listGoalsByTenant,
  listApprovalRequests,
  listPlansByGoal,
  listTasksByGoal,
  migrateDb,
  openDb,
  setGoalCurrentPlan,
  updateGoalStatus,
  updatePlanStatus,
  updateTaskStatus,
  ph,
  requeueOutboxEvent,
} from "@axyron/db";
import {
  AuthError,
  LocalOwnerIdentityProvider,
  approveApprovalRequest,
  evaluatePolicy,
  assertTenantAccess,
  parseBearerAuthorization,
  issueSessionToken,
  rejectApprovalRequest,
  type AuthContext,
  type IdentityProvider,
} from "@axyron/security";
import { createDbApplicationPorts, createDbApprovalStore } from "./application-runtime.ts";
import { startOutboxWorker, type StartedOutboxWorker } from "./worker.ts";

export interface InProcessWorkerOptions {
  pollIntervalMs?: number;
  sweepIntervalMs?: number;
  workerId?: string;
}

export interface ApiServerOptions {
  config?: AppConfig;
  port?: number;
  host?: string;
  db?: AnyDb;
  identityProvider?: IdentityProvider;
  /** Starts the outbox OODA worker inside the API process when provided. */
  worker?: InProcessWorkerOptions;
}

export interface StartedApiServer {
  server: http.Server;
  port: number;
  url: string;
  db: AnyDb;
  /** In-process OODA worker handle when `worker` was requested. */
  worker: StartedOutboxWorker | null;
  close: () => Promise<void>;
}

type JsonObject = Record<string, unknown>;

interface RouteMatch {
  params: Record<string, string>;
}

function pickHeader(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) return value[0];
  if (typeof value === "string" && value.trim().length > 0) return value;
  return undefined;
}

function sendJson(res: http.ServerResponse, status: number, body: unknown, headers?: Record<string, string>): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload).toString(),
    ...headers,
  });
  res.end(payload);
}

async function readJsonBody(req: http.IncomingMessage, limitBytes = 1024 * 1024): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > limitBytes) {
      throw new DomainError("PAYLOAD_TOO_LARGE", "Request body too large", 413);
    }
    chunks.push(buf);
  }
  if (chunks.length === 0) return {};
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new DomainError("INVALID_JSON", "Request body must be valid JSON", 400);
  }
}

function asObject(value: unknown, field = "body"): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new DomainError("VALIDATION_ERROR", `${field} must be a JSON object`, 400);
  }
  return value as JsonObject;
}

function asString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new DomainError("VALIDATION_ERROR", `${field} must be a non-empty string`, 400);
  }
  return value;
}

function asOptionalString(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new DomainError("VALIDATION_ERROR", `${field} must be a string`, 400);
  const t = value.trim();
  return t.length === 0 ? undefined : t;
}

function matchPath(pathname: string, pattern: string): RouteMatch | null {
  const a = pathname.split("/").filter(Boolean);
  const b = pattern.split("/").filter(Boolean);
  if (a.length !== b.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < b.length; i++) {
    const bp = b[i]!;
    const ap = a[i]!;
    if (bp.startsWith(":")) {
      params[bp.slice(1)] = decodeURIComponent(ap);
    } else if (bp !== ap) {
      return null;
    }
  }
  return { params };
}

function errBody(err: unknown, requestId: string, correlationId: string): { status: number; body: unknown } {
  if (err instanceof AuthError) {
    return {
      status: err.status,
      body: { ok: false, error: { code: err.code, message: err.message }, requestId, correlationId },
    };
  }
  if (err instanceof DomainError) {
    return {
      status: err.status,
      body: {
        ok: false,
        error: { code: err.code, message: err.message, ...(err.details !== undefined ? { details: err.details } : {}) },
        requestId,
        correlationId,
      },
    };
  }
  const message = err instanceof Error ? err.message : "Internal server error";
  return {
    status: 500,
    body: { ok: false, error: { code: "INTERNAL_ERROR", message }, requestId, correlationId },
  };
}

async function ensureTenant(
  db: DbClient | TxClient,
  tenantId: string,
  opts: { name?: string; ownerUserId?: string; ownerEmail?: string } = {},
): Promise<void> {
  const name = opts.name ?? "Local Owner Tenant";
  const ownerUserId = opts.ownerUserId ?? null;
  const ownerEmail = opts.ownerEmail ?? "owner@local.axyron";

  const existing = await getTenantById(db, tenantId);
  if (!existing) {
    await createTenant(db, { id: tenantId, name, ownerUserId, config: { bootstrap: true } });
  }

  if (ownerUserId) {
    const userRes = await db.query<{ id: string }>(
      `SELECT id FROM users WHERE id = ${ph(db.kind, 1)} LIMIT 1`,
      [ownerUserId],
    );
    if (!userRes.rows[0]) {
      const now = nowIso();
      await db.query(
        `INSERT INTO users (id, email, display_name, password_hash, status, created_at)
         VALUES (${ph(db.kind, 1)}, ${ph(db.kind, 2)}, ${ph(db.kind, 3)}, ${ph(db.kind, 4)}, ${ph(db.kind, 5)}, ${ph(db.kind, 6)})`,
        [ownerUserId, ownerEmail, "Local Owner", null, "active", now],
      );
    }

    const memRes = await db.query<{ id: string }>(
      `SELECT id FROM memberships WHERE tenant_id = ${ph(db.kind, 1)} AND user_id = ${ph(db.kind, 2)} LIMIT 1`,
      [tenantId, ownerUserId],
    );
    if (!memRes.rows[0]) {
      await db.query(
        `INSERT INTO memberships (id, tenant_id, user_id, role, status, created_at)
         VALUES (${ph(db.kind, 1)}, ${ph(db.kind, 2)}, ${ph(db.kind, 3)}, ${ph(db.kind, 4)}, ${ph(db.kind, 5)}, ${ph(db.kind, 6)})`,
        [newId("mbr"), tenantId, ownerUserId, "owner", "active", nowIso()],
      );
    }
  }
}

async function recordMutationSideEffects(
  db: DbClient | TxClient,
  input: {
    tenantId: string;
    actor: AuthContext;
    action: string;
    targetType: string;
    targetId: string;
    correlationId: string;
    causationId?: string | null;
    requestId: string;
    outcome?: "success" | "failure" | "blocked" | "pending";
    payload?: JsonObject;
    subjectType?: string;
    subjectId?: string;
  },
): Promise<void> {
  const eventId = newId("evt");
  const auditId = newId("aud");
  const occurredAt = nowIso();
  const payload = input.payload ?? {};
  await insertAuditEvent(db, {
    id: auditId,
    tenantId: input.tenantId,
    occurredAt,
    actorType: input.actor.actorType,
    actorId: input.actor.actorId,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId,
    authorization: "allow",
    outcome: input.outcome ?? "success",
    correlationId: input.correlationId,
    causationId: input.causationId ?? null,
    requestId: input.requestId,
    evidenceRef: null,
    payload,
  });
  await enqueueOutboxEvent(db, {
    id: eventId,
    tenantId: input.tenantId,
    eventType: `axyron.${input.targetType}.${input.action}.v1`,
    schemaVersion: "1.0",
    occurredAt,
    producer: "control-plane-api",
    correlationId: input.correlationId,
    causationId: input.causationId ?? auditId,
    idempotencyKey: `${input.action}:${input.targetType}:${input.targetId}:${auditId}`,
    subjectType: input.subjectType ?? input.targetType,
    subjectId: input.subjectId ?? input.targetId,
    payload: {
      ...payload,
      audit_event_id: auditId,
      actor_id: input.actor.actorId,
      actor_type: input.actor.actorType,
    },
  });
}

/** Audit-only side effect for mutations whose domain outbox events are emitted by a use case. */
async function recordAuditOnly(
  db: DbClient | TxClient,
  input: {
    tenantId: string;
    actor: AuthContext;
    action: string;
    targetType: string;
    targetId: string;
    correlationId: string;
    requestId: string;
    outcome?: "success" | "failure" | "blocked" | "pending";
    payload?: JsonObject;
  },
): Promise<void> {
  await insertAuditEvent(db, {
    id: newId("aud"),
    tenantId: input.tenantId,
    occurredAt: nowIso(),
    actorType: input.actor.actorType,
    actorId: input.actor.actorId,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId,
    authorization: "allow",
    outcome: input.outcome ?? "success",
    correlationId: input.correlationId,
    causationId: null,
    requestId: input.requestId,
    evidenceRef: null,
    payload: input.payload ?? {},
  });
}

/**
 * Presents an already-open transaction as a TransactionalDb so repositories that
 * manage their own transaction join the outer one instead of nesting BEGIN/COMMIT
 * (not supported by SQLite).
 */
function txAsTransactionalDb(tx: TxClient): AnyDb {
  return {
    kind: tx.kind,
    query: <T = Record<string, unknown>>(sql: string, params?: unknown[]) => tx.query<T>(sql, params),
    exec: (sql: string) => tx.exec(sql),
    close: async () => {},
    transaction: async <T>(fn: (client: TxClient) => Promise<T>): Promise<T> => fn(tx),
  };
}

interface ApprovalContinuation {
  targetType: "goal" | "task";
  targetId: string;
  fromStatus: string;
  toStatus: string;
}

/**
 * Continues the goal/task flow after an approval decision.
 *
 * Only entities currently in `pending_approval` are transitioned:
 * - approve: goal -> planned, task -> ready
 * - reject:  goal -> rejected, task -> rejected
 *
 * Any other (or missing) entity status is a no-op so the approval decision itself
 * still succeeds. Returns the applied transition, if any.
 */
async function continueApprovalSubject(
  db: DbClient | TxClient,
  input: {
    tenantId: string;
    approvalId: string;
    approval: { subjectType: string; subjectId: string };
    decision: "approve" | "reject";
    actor: AuthContext;
    correlationId: string;
    requestId: string;
  },
): Promise<ApprovalContinuation | null> {
  const { tenantId, approval, decision } = input;
  if (approval.subjectType !== "goal" && approval.subjectType !== "task") return null;

  let continuation: ApprovalContinuation;
  if (approval.subjectType === "goal") {
    const goal = await getGoalById(db, tenantId, approval.subjectId);
    if (!goal || goal.status !== "pending_approval") return null;
    const nextStatus: GoalStatus = decision === "approve" ? "planned" : "rejected";
    assertGoalTransition(goal.status, nextStatus);
    await updateGoalStatus(db, tenantId, goal.id, nextStatus);
    continuation = { targetType: "goal", targetId: goal.id, fromStatus: goal.status, toStatus: nextStatus };
  } else {
    const task = await getTaskById(db, tenantId, approval.subjectId);
    if (!task || task.status !== "pending_approval") return null;
    const nextStatus: TaskStatus = decision === "approve" ? "ready" : "rejected";
    assertTaskTransition(task.status, nextStatus);
    await updateTaskStatus(db, tenantId, task.id, nextStatus);
    continuation = { targetType: "task", targetId: task.id, fromStatus: task.status, toStatus: nextStatus };
  }

  await recordAuditOnly(db, {
    tenantId,
    actor: input.actor,
    action: decision === "approve" ? "approved" : "rejected",
    targetType: continuation.targetType,
    targetId: continuation.targetId,
    correlationId: input.correlationId,
    requestId: input.requestId,
    payload: {
      approval_id: input.approvalId,
      decision,
      from_status: continuation.fromStatus,
      to_status: continuation.toStatus,
    },
  });
  return continuation;
}

function publicGoalConstraints(constraints: Record<string, unknown>): Record<string, unknown> {
  const { _application: _internal, ...rest } = constraints;
  return rest;
}

function goalSummary(row: GoalRow) {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    title: row.title,
    objective: row.objective,
    status: row.status,
    priority: row.priority,
    success_criteria: row.success_criteria,
    constraints: publicGoalConstraints(row.constraints),
    current_plan_id: row.current_plan_id,
    context_summary: row.context_summary,
    created_at: row.created_at,
    updated_at: row.updated_at,
    completed_at: row.completed_at,
  };
}

function planSummary(row: PlanRow) {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    goal_id: row.goal_id,
    version: row.version,
    status: row.status,
    trigger: row.trigger,
    rationale: row.rationale,
    risk_level: row.risk_level,
    created_by_type: row.created_by_type,
    created_by_id: row.created_by_id,
    created_at: row.created_at,
  };
}

function taskSummary(row: TaskRow) {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    goal_id: row.goal_id,
    plan_id: row.plan_id,
    title: row.title,
    description: row.description,
    type: row.type,
    status: row.status,
    priority: row.priority,
    attempt_count: row.attempt_count,
    max_attempts: row.max_attempts,
    last_error_code: row.last_error_code,
    blocked_reason: row.blocked_reason,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function evidenceSummary(row: EvidenceRow) {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    subject_type: row.subject_type,
    subject_id: row.subject_id,
    kind: row.kind,
    uri_ref: row.uri_ref,
    content_hash: row.content_hash,
    mime_type: row.mime_type,
    size_bytes: row.size_bytes,
    producer_type: row.producer_type,
    producer_id: row.producer_id,
    metadata: row.metadata,
    created_at: row.created_at,
  };
}

function getTenantHeader(req: http.IncomingMessage): string | undefined {
  return pickHeader(req.headers["x-tenant-id"]);
}

async function authenticate(
  req: http.IncomingMessage,
  identityProvider: IdentityProvider,
): Promise<AuthContext> {
  const token = parseBearerAuthorization(pickHeader(req.headers["authorization"]));
  if (!token) {
    throw new AuthError("UNAUTHORIZED", "Missing bearer token");
  }
  const ctx = await identityProvider.authenticateBearer(token);
  if (!ctx) {
    throw new AuthError("UNAUTHORIZED", "Invalid bearer token");
  }
  return ctx;
}

async function requireAuthAndTenant(
  req: http.IncomingMessage,
  identityProvider: IdentityProvider,
  opts?: { tenantFromQuery?: string | undefined; requireTenantHeader?: boolean },
): Promise<{ auth: AuthContext; tenantId: string }> {
  const auth = await authenticate(req, identityProvider);
  const headerTenant = getTenantHeader(req);
  const queryTenant = opts?.tenantFromQuery;
  const requested = headerTenant ?? queryTenant;
  if (!requested) {
    throw new AuthError("FORBIDDEN", "x-tenant-id header is required");
  }
  if (headerTenant && queryTenant && headerTenant !== queryTenant) {
    throw new AuthError("FORBIDDEN", "Tenant header/query mismatch");
  }
  const tenantId = assertTenantAccess(auth, requested);
  return { auth, tenantId };
}

export type MembershipRole = "owner" | "admin" | "operator" | "viewer" | "agent_service";

/**
 * Resolves the caller's role from an active membership. The local owner is
 * treated as `owner` before the bootstrap membership exists; any other
 * identity without membership is rejected.
 */
async function resolveMembershipRole(
  db: DbClient | TxClient,
  auth: AuthContext,
  tenantId: string,
): Promise<MembershipRole> {
  const res = await db.query<{ role: string }>(
    `SELECT role FROM memberships WHERE tenant_id = ${ph(db.kind, 1)} AND user_id = ${ph(db.kind, 2)} AND status = 'active' LIMIT 1`,
    [tenantId, auth.actorId],
  );
  const raw = res.rows[0]?.role;
  if (raw === "owner" || raw === "admin" || raw === "operator" || raw === "viewer" || raw === "agent_service") {
    return raw;
  }
  if (auth.authMode === "local-owner") return "owner";
  throw new AuthError("FORBIDDEN", "No active membership for tenant");
}

async function requireRole(
  db: DbClient | TxClient,
  auth: AuthContext,
  tenantId: string,
  allowed: readonly MembershipRole[],
  action: string,
): Promise<MembershipRole> {
  const role = await resolveMembershipRole(db, auth, tenantId);
  if (!allowed.includes(role)) {
    throw new AuthError("FORBIDDEN", `Role '${role}' cannot perform ${action}`);
  }
  return role;
}

/** Records a CEO Core decision (append-only `decisions` table). */
async function recordCeoDecision(
  db: DbClient | TxClient,
  input: {
    tenantId: string;
    actor: AuthContext;
    decisionType: string;
    summary: string;
    rationale?: string | undefined;
    goalId?: string | undefined;
    planId?: string | undefined;
    taskId?: string | undefined;
    inputRefs?: unknown[] | undefined;
    output?: Record<string, unknown> | undefined;
  },
): Promise<void> {
  await insertDecision(db, {
    id: newId("decision"),
    tenantId: input.tenantId,
    ...(input.goalId !== undefined ? { goalId: input.goalId } : {}),
    ...(input.planId !== undefined ? { planId: input.planId } : {}),
    ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
    actorType: input.actor.actorType,
    actorId: input.actor.actorId,
    decisionType: input.decisionType,
    summary: input.summary,
    ...(input.rationale !== undefined ? { rationale: input.rationale } : {}),
    ...(input.inputRefs !== undefined ? { inputRefs: input.inputRefs } : {}),
    ...(input.output !== undefined ? { output: input.output } : {}),
  });
}

const AUTONOMY_LEVELS = ["supervised", "semi_autonomous", "autonomous"] as const;
type AutonomyLevel = (typeof AUTONOMY_LEVELS)[number];

function validateGoalConstraints(constraints: JsonObject): void {
  const maxActions = constraints["max_actions"];
  if (maxActions !== undefined && !(typeof maxActions === "number" && Number.isInteger(maxActions) && maxActions >= 0)) {
    throw new DomainError("VALIDATION_ERROR", "constraints.max_actions must be a non-negative integer", 400);
  }
  const autonomy = constraints["autonomy_level"];
  if (autonomy !== undefined && !(typeof autonomy === "string" && (AUTONOMY_LEVELS as readonly string[]).includes(autonomy))) {
    throw new DomainError("VALIDATION_ERROR", `constraints.autonomy_level must be one of ${AUTONOMY_LEVELS.join("|")}`, 400);
  }
}

function goalAutonomyLevel(constraints: JsonObject): AutonomyLevel {
  const raw = constraints["autonomy_level"];
  return typeof raw === "string" && (AUTONOMY_LEVELS as readonly string[]).includes(raw) ? (raw as AutonomyLevel) : "autonomous";
}

/** Enforces `constraints.max_actions` counting tasks already created for the goal. */
async function assertActionBudget(
  db: DbClient | TxClient,
  tenantId: string,
  goal: GoalRow,
  newActions: number,
): Promise<void> {
  const raw = goal.constraints["max_actions"];
  if (raw === undefined) return;
  const max = typeof raw === "number" && Number.isInteger(raw) && raw >= 0 ? raw : 0;
  const existing = await listTasksByGoal(db, tenantId, goal.id);
  if (existing.length + newActions > max) {
    throw new DomainError("BUDGET_EXCEEDED", `Goal action budget exhausted (max_actions=${max})`, 409, {
      goal_id: goal.id,
      max_actions: max,
      used: existing.length,
      requested: newActions,
    });
  }
}

type PolicyRisk = "low" | "medium" | "high";

interface PolicyActionInput {
  type: string;
  riskLevel?: PolicyRisk;
  category?: string;
  highImpact?: boolean;
  resource?: string;
  metadata?: Record<string, unknown>;
}

/**
 * Evaluates an action with the policy engine and enforces the outcome:
 * deny => 403, require_approval => needs an approved, unexpired approval bound
 * to the subject and action type (409 otherwise).
 */
async function assertPolicyAllows(
  db: DbClient | TxClient,
  auth: AuthContext,
  tenantId: string,
  action: PolicyActionInput,
  subject?: { kind: "goal" | "task"; id: string },
): Promise<void> {
  const evaluation = evaluatePolicy(
    {
      type: action.type,
      tenantId,
      ...(action.riskLevel !== undefined ? { riskLevel: action.riskLevel } : {}),
      ...(action.category !== undefined ? { category: action.category } : {}),
      ...(action.highImpact ? { highImpact: true } : {}),
      ...(action.resource !== undefined ? { resource: action.resource } : {}),
      ...(action.metadata !== undefined ? { metadata: action.metadata } : {}),
    },
    {
      auth: { tenantId: auth.tenantId, actorId: auth.actorId, actorType: auth.actorType, authMode: auth.authMode },
      channel: "internal",
    },
  );
  if (evaluation.decision === "deny") {
    throw new DomainError("POLICY_DENIED", evaluation.reasons.join("; ") || "Action denied by policy", 403, {
      matched_rules: evaluation.matchedRules,
    });
  }
  if (evaluation.decision === "require_approval") {
    if (subject) {
      const approved = await listApprovalRequests(db, { tenantId, status: "approved", limit: 100 });
      const now = nowIso();
      const usable = approved.find((approval) =>
        approval.subject_id === subject.id &&
        approval.action_type === action.type &&
        (approval.expires_at === null || approval.expires_at > now),
      );
      if (usable) return;
    }
    throw new DomainError("APPROVAL_REQUIRED", `Action ${action.type} requires an approved approval`, 409, {
      approval_action: action.type,
    });
  }
}

interface IdempotencyContext {
  key: string;
  route: string;
  requestHash: string;
}

async function maybeReplayIdempotent(
  db: DbClient | TxClient,
  tenantId: string,
  actorId: string,
  idem: IdempotencyContext | null,
): Promise<{ status: number; body: unknown } | null> {
  if (!idem) return null;
  const existing = await getIdempotencyKey(db, tenantId, actorId, idem.route, idem.key);
  if (!existing) return null;
  if (existing.request_hash !== idem.requestHash) {
    throw new DomainError("IDEMPOTENCY_KEY_CONFLICT", "Idempotency-Key reuse with different request payload", 409, {
      route: idem.route,
      idempotency_key: idem.key,
    });
  }
  return { status: existing.status_code, body: existing.response_json };
}

async function storeIdempotent(
  db: DbClient | TxClient,
  tenantId: string,
  actorId: string,
  idem: IdempotencyContext | null,
  statusCode: number,
  body: unknown,
  resourceType?: string | null,
  resourceId?: string | null,
): Promise<void> {
  if (!idem) return;
  try {
    await insertIdempotencyKey(db, {
      id: newId("idem"),
      tenantId,
      actorId,
      route: idem.route,
      idempotencyKey: idem.key,
      requestHash: idem.requestHash,
      statusCode,
      responseJson: body,
      resourceType: resourceType ?? null,
      resourceId: resourceId ?? null,
    });
  } catch (err) {
    // Race-safe fallback: if another request stored the same key, keep original response.
    const existing = await getIdempotencyKey(db, tenantId, actorId, idem.route, idem.key);
    if (!existing) throw err;
    if (existing.request_hash !== idem.requestHash) {
      throw new DomainError("IDEMPOTENCY_KEY_CONFLICT", "Idempotency-Key reuse with different request payload", 409, {
        route: idem.route,
        idempotency_key: idem.key,
      });
    }
    // same payload already stored by concurrent request; ignore
  }
}

function getIdempotencyContext(req: http.IncomingMessage, route: string, body: unknown): IdempotencyContext | null {
  const key = pickHeader(req.headers["idempotency-key"]);
  if (!key) return null;
  const trimmed = key.trim();
  if (!trimmed) return null;
  if (trimmed.length > 200) {
    throw new DomainError("VALIDATION_ERROR", "Idempotency-Key is too long", 400);
  }
  return { key: trimmed, route, requestHash: payloadHash(body) };
}

function parseGoalCreateBody(body: unknown): {
  title: string;
  objective: string;
  priority: "low" | "normal" | "high" | "critical";
  successCriteria: ReturnType<typeof validateSuccessCriteria>;
  constraints: JsonObject;
  projectId?: string;
  createInitialPlan: boolean;
  plan?: { rationale?: string; tasks?: Array<{ title: string; description?: string; type?: string; priority?: string; idempotencyKey?: string; maxAttempts?: number; successCriteria?: ReturnType<typeof validateSuccessCriteria>; riskLevel?: "low" | "medium" | "high" }> };
} {
  const o = asObject(body);
  const title = asString(o["title"], "title");
  const objective = asString(o["objective"], "objective");
  const priorityRaw = asOptionalString(o["priority"], "priority") ?? "normal";
  const allowedP = new Set(["low", "normal", "high", "critical"]);
  if (!allowedP.has(priorityRaw)) throw new DomainError("VALIDATION_ERROR", "priority is invalid", 400);
  const successCriteria = validateSuccessCriteria(o["success_criteria"]);
  const constraints = (o["constraints"] && typeof o["constraints"] === "object" && !Array.isArray(o["constraints"])) ? (o["constraints"] as JsonObject) : {};
  const projectId = asOptionalString(o["project_id"], "project_id");
  const createInitialPlan = o["create_initial_plan"] === true || o["plan"] !== undefined;
  let plan: { rationale?: string; tasks?: Array<{ title: string; description?: string; type?: string; priority?: string; idempotencyKey?: string; maxAttempts?: number }> } | undefined;
  if (o["plan"] !== undefined) {
    const p = asObject(o["plan"], "plan");
    const rationale = asOptionalString(p["rationale"], "plan.rationale");
    const tasksRaw = p["tasks"];
    let tasks: Array<{ title: string; description?: string; type?: string; priority?: string; idempotencyKey?: string; maxAttempts?: number; successCriteria?: ReturnType<typeof validateSuccessCriteria>; riskLevel?: "low" | "medium" | "high" }> | undefined;
    if (tasksRaw !== undefined) {
      if (!Array.isArray(tasksRaw)) throw new DomainError("VALIDATION_ERROR", "plan.tasks must be an array", 400);
      tasks = tasksRaw.map((t, i) => {
        const to = asObject(t, `plan.tasks[${i}]`);
        const desc = asOptionalString(to["description"], `plan.tasks[${i}].description`);
        const type = asOptionalString(to["type"], `plan.tasks[${i}].type`);
        const priority = asOptionalString(to["priority"], `plan.tasks[${i}].priority`);
        const idempotencyKey = asOptionalString(to["idempotency_key"], `plan.tasks[${i}].idempotency_key`);
        const maxAttempts = typeof to["max_attempts"] === "number" && Number.isInteger(to["max_attempts"]) && to["max_attempts"] > 0 ? (to["max_attempts"] as number) : undefined;
        const successCriteria = to["success_criteria"] !== undefined ? validateSuccessCriteria(to["success_criteria"]) : undefined;
        const riskRaw = asOptionalString(to["risk_level"], `plan.tasks[${i}].risk_level`);
        if (riskRaw !== undefined && !["low", "medium", "high"].includes(riskRaw)) {
          throw new DomainError("VALIDATION_ERROR", `plan.tasks[${i}].risk_level invalid`, 400);
        }
        const riskLevel = riskRaw as "low" | "medium" | "high" | undefined;
        return {
          title: asString(to["title"], `plan.tasks[${i}].title`),
          ...(desc !== undefined ? { description: desc } : {}),
          ...(type !== undefined ? { type } : {}),
          ...(priority !== undefined ? { priority } : {}),
          ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
          ...(maxAttempts !== undefined ? { maxAttempts } : {}),
          ...(successCriteria !== undefined ? { successCriteria } : {}),
          ...(riskLevel !== undefined ? { riskLevel } : {}),
        };
      });
    }
    plan = {
      ...(rationale !== undefined ? { rationale } : {}),
      ...(tasks !== undefined ? { tasks } : {}),
    };
  }
  return {
    title,
    objective,
    priority: priorityRaw as "low" | "normal" | "high" | "critical",
    successCriteria,
    constraints,
    ...(projectId !== undefined ? { projectId } : {}),
    createInitialPlan,
    ...(plan !== undefined ? { plan } : {}),
  };
}

function normalizeTaskType(value: string | undefined): "analysis" | "orchestration" | "tool_execution" | "approval" | "human_input" | "verification" {
  const allowed = new Set(["analysis", "orchestration", "tool_execution", "approval", "human_input", "verification"]);
  const v = value ?? "analysis";
  if (!allowed.has(v)) throw new DomainError("VALIDATION_ERROR", `task.type invalid: ${v}`, 400);
  return v as "analysis" | "orchestration" | "tool_execution" | "approval" | "human_input" | "verification";
}

function normalizePriority(value: string | undefined): "low" | "normal" | "high" | "critical" {
  const allowed = new Set(["low", "normal", "high", "critical"]);
  const v = value ?? "normal";
  if (!allowed.has(v)) throw new DomainError("VALIDATION_ERROR", `priority invalid: ${v}`, 400);
  return v as "low" | "normal" | "high" | "critical";
}

function taskPolicyContext(input: {
  successCriteria?: ReturnType<typeof validateSuccessCriteria> | undefined;
  riskLevel?: "low" | "medium" | "high" | undefined;
}): JsonObject {
  return {
    ...(input.successCriteria !== undefined ? { success_criteria: input.successCriteria } : {}),
    ...(input.riskLevel !== undefined ? { risk_level: input.riskLevel } : {}),
  };
}

function parsePlanCreateBody(body: unknown): { rationale: string; riskLevel: "low" | "medium" | "high"; assumptions?: string[]; tasks?: Array<{ title: string; description?: string; type?: string; priority?: string; idempotencyKey?: string; maxAttempts?: number; successCriteria?: ReturnType<typeof validateSuccessCriteria>; riskLevel?: "low" | "medium" | "high" }> } {
  const o = asObject(body);
  const rationale = asString(o["rationale"], "rationale");
  const risk = asOptionalString(o["risk_level"], "risk_level") ?? "low";
  if (!["low", "medium", "high"].includes(risk)) throw new DomainError("VALIDATION_ERROR", "risk_level invalid", 400);
  const assumptions = Array.isArray(o["assumptions"]) ? o["assumptions"].map((a, i) => asString(a, `assumptions[${i}]`)) : undefined;
  let tasks: Array<{ title: string; description?: string; type?: string; priority?: string; idempotencyKey?: string; maxAttempts?: number; successCriteria?: ReturnType<typeof validateSuccessCriteria>; riskLevel?: "low" | "medium" | "high" }> | undefined;
  if (o["tasks"] !== undefined) {
    if (!Array.isArray(o["tasks"])) throw new DomainError("VALIDATION_ERROR", "tasks must be an array", 400);
    tasks = o["tasks"].map((t, i) => {
      const to = asObject(t, `tasks[${i}]`);
      const desc = asOptionalString(to["description"], `tasks[${i}].description`);
      const type = asOptionalString(to["type"], `tasks[${i}].type`);
      const priority = asOptionalString(to["priority"], `tasks[${i}].priority`);
      const idempotencyKey = asOptionalString(to["idempotency_key"], `tasks[${i}].idempotency_key`);
      const maxAttempts = typeof to["max_attempts"] === "number" && Number.isInteger(to["max_attempts"]) && to["max_attempts"] > 0 ? (to["max_attempts"] as number) : undefined;
      const successCriteria = to["success_criteria"] !== undefined ? validateSuccessCriteria(to["success_criteria"]) : undefined;
      const riskRaw = asOptionalString(to["risk_level"], `tasks[${i}].risk_level`);
      if (riskRaw !== undefined && !["low", "medium", "high"].includes(riskRaw)) {
        throw new DomainError("VALIDATION_ERROR", `tasks[${i}].risk_level invalid`, 400);
      }
      const riskLevel = riskRaw as "low" | "medium" | "high" | undefined;
      return {
        title: asString(to["title"], `tasks[${i}].title`),
        ...(desc !== undefined ? { description: desc } : {}),
        ...(type !== undefined ? { type } : {}),
        ...(priority !== undefined ? { priority } : {}),
        ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
        ...(maxAttempts !== undefined ? { maxAttempts } : {}),
        ...(successCriteria !== undefined ? { successCriteria } : {}),
        ...(riskLevel !== undefined ? { riskLevel } : {}),
      };
    });
  }
  return {
    rationale,
    riskLevel: risk as "low" | "medium" | "high",
    ...(assumptions !== undefined ? { assumptions } : {}),
    ...(tasks !== undefined ? { tasks } : {}),
  };
}

function parseTaskCreateBody(body: unknown): { title: string; description?: string; type: "analysis" | "orchestration" | "tool_execution" | "approval" | "human_input" | "verification"; priority: "low" | "normal" | "high" | "critical"; idempotencyKey?: string; maxAttempts?: number; successCriteria?: ReturnType<typeof validateSuccessCriteria>; riskLevel?: "low" | "medium" | "high" } {
  const o = asObject(body);
  const description = asOptionalString(o["description"], "description");
  const idempotencyKey = asOptionalString(o["idempotency_key"], "idempotency_key");
  const maxAttempts = typeof o["max_attempts"] === "number" && Number.isInteger(o["max_attempts"]) && o["max_attempts"] > 0 ? (o["max_attempts"] as number) : undefined;
  const successCriteria = o["success_criteria"] !== undefined ? validateSuccessCriteria(o["success_criteria"]) : undefined;
  const riskRaw = asOptionalString(o["risk_level"], "risk_level");
  if (riskRaw !== undefined && !["low", "medium", "high"].includes(riskRaw)) {
    throw new DomainError("VALIDATION_ERROR", "risk_level invalid", 400);
  }
  const riskLevel = riskRaw as "low" | "medium" | "high" | undefined;
  return {
    title: asString(o["title"], "title"),
    ...(description !== undefined ? { description } : {}),
    type: normalizeTaskType(asOptionalString(o["type"], "type")),
    priority: normalizePriority(asOptionalString(o["priority"], "priority")),
    ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
    ...(maxAttempts !== undefined ? { maxAttempts } : {}),
    ...(successCriteria !== undefined ? { successCriteria } : {}),
    ...(riskLevel !== undefined ? { riskLevel } : {}),
  };
}

function parseEvidenceBody(body: unknown): { kind: string; uriRef: string; contentHash?: string; mimeType?: string; sizeBytes?: number; metadata?: JsonObject } {
  const o = asObject(body);
  const kind = asString(o["kind"], "kind");
  const uriRef = asString(o["uri_ref"], "uri_ref");
  const contentHash = asOptionalString(o["content_hash"], "content_hash");
  const mimeType = asOptionalString(o["mime_type"], "mime_type");
  const sizeBytes = typeof o["size_bytes"] === "number" && Number.isInteger(o["size_bytes"]) && o["size_bytes"] >= 0 ? (o["size_bytes"] as number) : undefined;
  const metadata = (o["metadata"] && typeof o["metadata"] === "object" && !Array.isArray(o["metadata"])) ? (o["metadata"] as JsonObject) : undefined;
  return {
    kind,
    uriRef,
    ...(contentHash !== undefined ? { contentHash } : {}),
    ...(mimeType !== undefined ? { mimeType } : {}),
    ...(sizeBytes !== undefined ? { sizeBytes } : {}),
    ...(metadata !== undefined ? { metadata } : {}),
  };
}

function parseEvaluateBody(body: unknown): { decision: "pass" | "fail"; criteriaType: "manual_attestation" | "task_status"; note?: string } {
  const o = asObject(body ?? {});
  const decisionRaw = asOptionalString(o["decision"], "decision") ?? "pass";
  if (decisionRaw !== "pass" && decisionRaw !== "fail") throw new DomainError("VALIDATION_ERROR", "decision must be pass|fail", 400);
  const criteriaType = asOptionalString(o["criteria_type"], "criteria_type") ?? "manual_attestation";
  if (criteriaType !== "manual_attestation" && criteriaType !== "task_status") {
    throw new DomainError("VALIDATION_ERROR", "criteria_type must be manual_attestation|task_status", 400);
  }
  const note = asOptionalString(o["note"], "note");
  return { decision: decisionRaw, criteriaType, ...(note !== undefined ? { note } : {}) };
}

const TASK_PATHS: Record<string, TaskStatus[]> = {
  // to succeeded
  "pending->succeeded": ["ready", "queued", "leased", "running", "succeeded"],
  "ready->succeeded": ["queued", "leased", "running", "succeeded"],
  "queued->succeeded": ["leased", "running", "succeeded"],
  "leased->succeeded": ["running", "succeeded"],
  "running->succeeded": ["succeeded"],
  "failed->succeeded": ["ready", "queued", "leased", "running", "succeeded"],
  "blocked->succeeded": ["ready", "queued", "leased", "running", "succeeded"],
  "succeeded->succeeded": [],
  "verified->succeeded": [],
  // to failed
  "pending->failed": ["ready", "queued", "failed"],
  "ready->failed": ["queued", "failed"],
  "queued->failed": ["failed"],
  "leased->failed": ["failed"],
  "running->failed": ["failed"],
  "blocked->failed": ["ready", "queued", "failed"],
  "failed->failed": [],
};

function pathForTask(from: TaskStatus, to: TaskStatus): TaskStatus[] {
  const key = `${from}->${to}`;
  const p = TASK_PATHS[key];
  if (!p) throw new DomainError("INVALID_STATE_TRANSITION", `No supported task evaluation path: ${from} -> ${to}`, 409);
  return p;
}

async function transitionTaskBySteps(
  db: DbClient | TxClient,
  tenantId: string,
  taskId: string,
  current: TaskStatus,
  target: TaskStatus,
): Promise<TaskRow> {
  const steps = pathForTask(current, target);
  let status = current;
  let row: TaskRow | null = null;
  for (const next of steps) {
    assertTaskTransition(status, next);
    row = await updateTaskStatus(db, tenantId, taskId, next);
    if (!row) throw new DomainError("NOT_FOUND", "Task not found", 404);
    status = next;
  }
  if (!row) {
    const existing = await getTaskById(db, tenantId, taskId);
    if (!existing) throw new DomainError("NOT_FOUND", "Task not found", 404);
    return existing;
  }
  return row;
}

const GOAL_STATUSES: ReadonlySet<string> = new Set([
  "draft", "planned", "in_progress", "evaluating", "pending_approval",
  "blocked", "replanning", "completed", "failed", "cancelled", "rejected",
]);

// Canonical task status list, used to validate transition targets.
const TASK_STATUS_ORDER: readonly TaskStatus[] = [
  "pending", "ready", "pending_approval", "queued", "leased", "running",
  "succeeded", "failed", "blocked", "dead_letter", "rejected", "cancelled", "verified",
];

const TASK_STATUSES: ReadonlySet<string> = new Set(TASK_STATUS_ORDER);

function parseTransitionStatus(body: unknown, allowed: ReadonlySet<string>, entity: "goal" | "task"): string {
  const o = asObject(body);
  const to = asString(o["to_status"], "to_status");
  if (!allowed.has(to)) {
    throw new DomainError("VALIDATION_ERROR", `Unknown ${entity} status: ${to}`, 400);
  }
  return to;
}

async function ensureGoalPlanCompatible(db: DbClient | TxClient, tenantId: string, goalId: string): Promise<GoalRow> {
  const goal = await getGoalById(db, tenantId, goalId);
  if (!goal) throw new DomainError("NOT_FOUND", "Goal not found", 404);
  // allow plan creation from these states; transition goal to planned when needed
  if (goal.status === "draft") {
    assertGoalTransition(goal.status, "planned");
    const updated = await updateGoalStatus(db, tenantId, goalId, "planned");
    if (!updated) throw new DomainError("NOT_FOUND", "Goal not found", 404);
    return updated;
  }
  if (goal.status === "replanning") {
    assertGoalTransition(goal.status, "planned");
    const updated = await updateGoalStatus(db, tenantId, goalId, "planned");
    if (!updated) throw new DomainError("NOT_FOUND", "Goal not found", 404);
    return updated;
  }
  if (goal.status === "failed" || goal.status === "blocked") {
    // move via replanning if possible
    if (goal.status === "failed") {
      assertGoalTransition("failed", "replanning");
      await updateGoalStatus(db, tenantId, goalId, "replanning");
      assertGoalTransition("replanning", "planned");
      const updated = await updateGoalStatus(db, tenantId, goalId, "planned");
      if (!updated) throw new DomainError("NOT_FOUND", "Goal not found", 404);
      return updated;
    }
    // blocked -> replanning -> planned
    assertGoalTransition("blocked", "replanning");
    await updateGoalStatus(db, tenantId, goalId, "replanning");
    assertGoalTransition("replanning", "planned");
    const updated = await updateGoalStatus(db, tenantId, goalId, "planned");
    if (!updated) throw new DomainError("NOT_FOUND", "Goal not found", 404);
    return updated;
  }
  // planned/in_progress/evaluating/pending_approval are acceptable to attach another plan version
  const allowed = new Set(["planned", "in_progress", "evaluating", "pending_approval"]);
  if (!allowed.has(goal.status)) {
    throw new DomainError("INVALID_STATE_TRANSITION", `Cannot create plan when goal is ${goal.status}`, 409);
  }
  return goal;
}

export function createApiServer(options: ApiServerOptions = {}): { server: http.Server; config: AppConfig; getDb: () => AnyDb | null } {
  const config = options.config ?? loadConfig(process.env);
  const logger = createLogger({ level: config.logLevel, service: "control-plane-api" });
  const identityProvider = options.identityProvider ?? new LocalOwnerIdentityProvider({
    token: config.localOwner.token,
    tenantId: config.localOwner.tenantId,
    userId: config.localOwner.userId,
    email: config.localOwner.email,
    sessionSecret: config.localOwner.sessionSecret,
  });
  let dbRef: AnyDb | null = options.db ?? null;

  const getDb = () => dbRef;

  async function ensureDb(): Promise<AnyDb> {
    if (dbRef) return dbRef;
    const opened = await openDb(config);
    await migrateDb(opened);
    dbRef = opened;
    return dbRef;
  }

  const server = http.createServer(async (req, res) => {
    const startedAt = Date.now();
    const requestId = pickHeader(req.headers[config.requestIdHeader]) ?? pickHeader(req.headers["x-request-id"]) ?? randomUUID();
    const correlationId = pickHeader(req.headers["x-correlation-id"]) ?? requestId;
    const baseHeaders: Record<string, string> = { "x-request-id": requestId, "x-correlation-id": correlationId };

    try {
      const method = (req.method ?? "GET").toUpperCase();
      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
      const pathname = url.pathname;

      if (method === "GET" && pathname === "/health") {
        sendJson(res, 200, { ok: true, service: "control-plane-api", ts: new Date().toISOString(), dbProfile: config.dbProfile }, baseHeaders);
        return;
      }

      // All /v1 routes require auth + tenant guard
      if (pathname === "/v1" || pathname.startsWith("/v1/")) {
        const db = await ensureDb();
        // Login exchanges the local-owner token for a signed session; it is the only unauthenticated /v1 route.
        if (pathname !== "/v1/auth/login") {
          // RBAC: viewers are read-only; agent_service may only touch task evidence/evaluation.
          const rbac = await requireAuthAndTenant(req, identityProvider);
          const rbacRole = await resolveMembershipRole(db, rbac.auth, rbac.tenantId);
          if (req.method !== "GET") {
            if (rbacRole === "viewer") {
              throw new AuthError("FORBIDDEN", "viewer role is read-only");
            }
            const agentServicePath = /^\/v1\/tasks\/[^/]+\/(evidence|evaluate)$/.test(pathname);
            if (rbacRole === "agent_service" && !agentServicePath) {
              throw new AuthError("FORBIDDEN", "agent_service role is limited to task evidence/evaluation");
            }
          }
        }

        // --- POST /v1/auth/login (exchange owner token for a signed session)
        if (method === "POST" && pathname === "/v1/auth/login") {
          const o = asObject(await readJsonBody(req));
          const token = asString(o["token"], "token");
          const identity = await identityProvider.authenticateBearer(token);
          if (!identity) throw new AuthError("UNAUTHORIZED", "Invalid credentials");
          const secret = config.localOwner.sessionSecret;
          if (!secret) throw new DomainError("SESSION_NOT_CONFIGURED", "LOCAL_SESSION_SECRET is not configured", 400);
          const ttlRaw = o["expires_in_ms"];
          const ttlMs = typeof ttlRaw === "number" && Number.isInteger(ttlRaw) && ttlRaw > 0
            ? Math.min(ttlRaw as number, 30 * 24 * 60 * 60 * 1000)
            : 8 * 60 * 60 * 1000;
          const session = issueSessionToken({
            secret, tenantId: identity.tenantId, actorId: identity.actorId,
            actorType: identity.actorType, subject: identity.subject, ttlMs,
          });
          const role = await resolveMembershipRole(db, identity, identity.tenantId);
          sendJson(res, 200, {
            ok: true,
            data: {
              session_token: session.token,
              expires_at: session.expires_at,
              identity: { tenant_id: identity.tenantId, actor_id: identity.actorId, subject: identity.subject },
              role,
            },
            requestId, correlationId,
          }, baseHeaders);
          return;
        }

        // --- GET /v1/auth/me
        if (method === "GET" && pathname === "/v1/auth/me") {
          const { auth, tenantId } = await requireAuthAndTenant(req, identityProvider);
          const role = await resolveMembershipRole(db, auth, tenantId);
          sendJson(res, 200, {
            ok: true,
            data: {
              identity: { tenant_id: tenantId, actor_id: auth.actorId, subject: auth.subject, actor_type: auth.actorType },
              role,
            },
            requestId, correlationId,
          }, baseHeaders);
          return;
        }

        // --- GET /v1/goals
        if (method === "GET" && pathname === "/v1/goals") {
          const { tenantId } = await requireAuthAndTenant(req, identityProvider);
          const rows = await listGoalsByTenant(db, tenantId);
          sendJson(res, 200, { ok: true, data: rows.map(goalSummary), requestId, correlationId }, baseHeaders);
          return;
        }

        // --- POST /v1/goals
        if (method === "POST" && pathname === "/v1/goals") {
          const { auth, tenantId } = await requireAuthAndTenant(req, identityProvider);
          const body = await readJsonBody(req);
          const idem = getIdempotencyContext(req, "POST /v1/goals", body);
          const replay = await maybeReplayIdempotent(db, tenantId, auth.actorId, idem);
          if (replay) { sendJson(res, replay.status, replay.body, baseHeaders); return; }
          const input = parseGoalCreateBody(body);
          validateGoalConstraints(input.constraints);

          const result = await db.transaction(async (tx) => {
            await ensureTenant(tx, tenantId, { ownerUserId: auth.actorId, ownerEmail: auth.subject });
            const goalId = newId("goal");
            const goal = await createGoal(tx, {
              id: goalId,
              tenantId,
              projectId: input.projectId ?? null,
              title: input.title,
              objective: input.objective,
              status: "draft",
              priority: input.priority,
              successCriteria: input.successCriteria,
              constraints: input.constraints,
              requestedBy: auth.actorId,
            });

            let plan: PlanRow | undefined;
            const tasks: TaskRow[] = [];
            if (input.createInitialPlan) {
              const planId = newId("plan");
              assertGoalTransition("draft", "planned");
              const createdByType = auth.actorType === "policy" ? "system" : auth.actorType;
              plan = await createPlan(tx, {
                id: planId,
                tenantId,
                goalId,
                version: 1,
                status: "active",
                trigger: "initial",
                rationale: input.plan?.rationale ?? "Initial plan (MVP bootstrap)",
                assumptions: input.plan?.tasks ? [] : [],
                riskLevel: "low",
                createdByType,
                createdById: auth.actorId,
              });
              await updateGoalStatus(tx, tenantId, goalId, "planned");
              await setGoalCurrentPlan(tx, tenantId, goalId, planId);
              await assertActionBudget(tx, tenantId, goal, (input.plan?.tasks ?? []).length);

              for (const t of (input.plan?.tasks ?? [])) {
                await assertPolicyAllows(tx, auth, tenantId, { type: "task.create", riskLevel: t.riskLevel ?? "low", resource: `goal:${goalId}` }, { kind: "goal", id: goalId });
                const task = await createTask(tx, {
                  id: newId("task"),
                  tenantId,
                  goalId,
                  planId,
                  title: t.title,
                  description: t.description ?? "",
                  type: normalizeTaskType(t.type),
                  status: "pending",
                  priority: normalizePriority(t.priority),
                  requiredCapabilities: [],
                  input: {},
                  expectedOutput: {},
                  policyContext: taskPolicyContext({ successCriteria: t.successCriteria, riskLevel: t.riskLevel }),
                  idempotencyKey: t.idempotencyKey ?? `task:${goalId}:${planId}:${t.title}:${tasks.length}`,
                  maxAttempts: t.maxAttempts ?? config.defaultTaskMaxAttempts,
                  dependsOn: [],
                });
                tasks.push(task);
                await recordMutationSideEffects(tx, {
                  tenantId, actor: auth, action: "created", targetType: "task", targetId: task.id,
                  correlationId, requestId, payload: { goal_id: goalId, plan_id: planId, title: task.title },
                  subjectType: "task", subjectId: task.id,
                });
              }

              await recordMutationSideEffects(tx, {
                tenantId, actor: auth, action: "created", targetType: "plan", targetId: plan.id,
                correlationId, requestId, payload: { goal_id: goalId, version: plan.version },
                subjectType: "plan", subjectId: plan.id,
              });
            }

            await recordMutationSideEffects(tx, {
              tenantId, actor: auth, action: "created", targetType: "goal", targetId: goal.id,
              correlationId, requestId, payload: { title: goal.title, has_initial_plan: Boolean(plan) },
              subjectType: "goal", subjectId: goal.id,
            });

            const freshGoal = (await getGoalById(tx, tenantId, goalId)) ?? goal;
            return { goal: freshGoal, plan, tasks };
          });

          const responseBody = {
            ok: true,
            data: {
              goal: goalSummary(result.goal),
              ...(result.plan ? { plan: planSummary(result.plan) } : {}),
              ...(result.tasks.length > 0 ? { tasks: result.tasks.map(taskSummary) } : {}),
            },
            requestId,
            correlationId,
          };
          await storeIdempotent(db, tenantId, auth.actorId, idem, 201, responseBody, "goal", result.goal.id);
          sendJson(res, 201, responseBody, baseHeaders);
          return;
        }

        // --- GET /v1/goals/:id
        {
          const m = method === "GET" ? matchPath(pathname, "/v1/goals/:id") : null;
          if (m) {
            const { tenantId } = await requireAuthAndTenant(req, identityProvider);
            assertTenantId(tenantId);
            const goal = await getGoalById(db, tenantId, m.params["id"]!);
            if (!goal) throw new DomainError("NOT_FOUND", "Goal not found", 404);
            const plans = await listPlansByGoal(db, tenantId, goal.id);
            const tasks = await listTasksByGoal(db, tenantId, goal.id);
            sendJson(res, 200, {
              ok: true,
              data: { goal: goalSummary(goal), plans: plans.map(planSummary), tasks: tasks.map(taskSummary) },
              requestId, correlationId,
            }, baseHeaders);
            return;
          }
        }

        // --- POST /v1/goals/:id/transition
        {
          const m = method === "POST" ? matchPath(pathname, "/v1/goals/:id/transition") : null;
          if (m) {
            const { auth, tenantId } = await requireAuthAndTenant(req, identityProvider);
            const goalId = m.params["id"]!;
            const body = await readJsonBody(req);
            const idem = getIdempotencyContext(req, `POST /v1/goals/${goalId}/transition`, body);
            const replay = await maybeReplayIdempotent(db, tenantId, auth.actorId, idem);
            if (replay) { sendJson(res, replay.status, replay.body, baseHeaders); return; }
            const toStatus = parseTransitionStatus(body, GOAL_STATUSES, "goal") as GoalStatus;

            const result = await db.transaction(async (tx) => {
              const goal = await getGoalById(tx, tenantId, goalId);
              if (!goal) throw new DomainError("NOT_FOUND", "Goal not found", 404);
              const fromStatus = goal.status as GoalStatus;
              let updated: GoalRow = goal;
              if (fromStatus !== toStatus) {
                assertGoalTransition(fromStatus, toStatus);
                const row = await updateGoalStatus(
                  tx, tenantId, goalId, toStatus,
                  toStatus === "completed" ? { completedAt: nowIso() } : undefined,
                );
                if (!row) throw new DomainError("NOT_FOUND", "Goal not found", 404);
                updated = row;
                await recordMutationSideEffects(tx, {
                  tenantId, actor: auth, action: "transitioned", targetType: "goal", targetId: goal.id,
                  correlationId, requestId,
                  payload: { from_status: fromStatus, to_status: toStatus },
                  subjectType: "goal", subjectId: goal.id,
                });
              }
              return { goal: updated, fromStatus, applied: fromStatus !== toStatus };
            });

            const responseBody = {
              ok: true,
              data: {
                goal: goalSummary(result.goal),
                transition: { from_status: result.fromStatus, to_status: toStatus, applied: result.applied },
              },
              requestId, correlationId,
            };
            await storeIdempotent(db, tenantId, auth.actorId, idem, 200, responseBody, "goal", result.goal.id);
            sendJson(res, 200, responseBody, baseHeaders);
            return;
          }
        }

        // --- POST /v1/goals/:id/plans
        {
          const m = method === "POST" ? matchPath(pathname, "/v1/goals/:id/plans") : null;
          if (m) {
            const { auth, tenantId } = await requireAuthAndTenant(req, identityProvider);
            const goalId = m.params["id"]!;
            const body = await readJsonBody(req);
            const idem = getIdempotencyContext(req, `POST /v1/goals/${goalId}/plans`, body);
            const replay = await maybeReplayIdempotent(db, tenantId, auth.actorId, idem);
            if (replay) { sendJson(res, replay.status, replay.body, baseHeaders); return; }
            const input = parsePlanCreateBody(body);

            // Compatible case (initial plan for a draft goal, no tasks/assumptions/risk overrides):
            // delegate to the application use case `createPlanForGoal`. Everything else keeps
            // the legacy contract (plan versions, inline tasks, assumptions, risk level).
            const routingGoal = await getGoalById(db, tenantId, goalId);
            if (!routingGoal) throw new DomainError("NOT_FOUND", "Goal not found", 404);
            const useApplicationEngine =
              routingGoal.status === "draft" &&
              input.tasks === undefined &&
              input.assumptions === undefined &&
              input.riskLevel === "low";
            if (useApplicationEngine) {
              const ports = createDbApplicationPorts(db, {
                tenantId,
                actorId: auth.actorId,
                actorType: auth.actorType,
              });
              const applied = await createPlanForGoal(
                { goals: ports.goals, plans: ports.plans, outbox: ports.outbox, clock: ports.clock, ids: ports.ids, uow: ports.uow },
                { tenant_id: tenantId, goal_id: goalId, summary: input.rationale, created_by: auth.actorId },
              );
              const planRow = await getPlanById(db, tenantId, applied.plan.plan_id);
              if (!planRow) throw new DomainError("INTERNAL_ERROR", "Plan not persisted", 500);
              await recordAuditOnly(db, {
                tenantId, actor: auth, action: "created", targetType: "plan", targetId: planRow.id,
                correlationId, requestId, payload: { goal_id: goalId, version: planRow.version, engine: "application" },
              });
              const responseBody = {
                ok: true,
                data: { plan: planSummary(planRow), tasks: [] },
                requestId, correlationId,
              };
              await storeIdempotent(db, tenantId, auth.actorId, idem, 201, responseBody, "plan", planRow.id);
              sendJson(res, 201, responseBody, baseHeaders);
              return;
            }

            const result = await db.transaction(async (tx) => {
              await ensureTenant(tx, tenantId, { ownerUserId: auth.actorId, ownerEmail: auth.subject });
              const goal = await ensureGoalPlanCompatible(tx, tenantId, goalId);
              const version = await getNextPlanVersion(tx, tenantId, goalId);
              const planId = newId("plan");
              const createdByType = auth.actorType === "policy" ? "system" : auth.actorType;
              const plan = await createPlan(tx, {
                id: planId,
                tenantId,
                goalId: goal.id,
                version,
                status: "active",
                trigger: version === 1 ? "initial" : "manual",
                rationale: input.rationale,
                assumptions: input.assumptions ?? [],
                riskLevel: input.riskLevel,
                createdByType,
                createdById: auth.actorId,
              });
              // supersede previous active plan if any
              const plans = await listPlansByGoal(tx, tenantId, goalId);
              for (const p of plans) {
                if (p.id !== plan.id && p.status === "active") {
                  assertPlanTransition(p.status as PlanStatus, "superseded");
                  await updatePlanStatus(tx, tenantId, p.id, "superseded");
                }
              }
              await setGoalCurrentPlan(tx, tenantId, goalId, planId);
              await assertActionBudget(tx, tenantId, goal, (input.tasks ?? []).length);

              const tasks: TaskRow[] = [];
              for (const t of (input.tasks ?? [])) {
                await assertPolicyAllows(tx, auth, tenantId, { type: "task.create", riskLevel: t.riskLevel ?? "low", resource: `goal:${goal.id}` }, { kind: "goal", id: goal.id });
                const task = await createTask(tx, {
                  id: newId("task"),
                  tenantId,
                  goalId: goal.id,
                  planId,
                  title: t.title,
                  description: t.description ?? "",
                  type: normalizeTaskType(t.type),
                  status: "pending",
                  priority: normalizePriority(t.priority),
                  requiredCapabilities: [],
                  input: {},
                  expectedOutput: {},
                  policyContext: taskPolicyContext({ successCriteria: t.successCriteria, riskLevel: t.riskLevel }),
                  idempotencyKey: t.idempotencyKey ?? `task:${goal.id}:${planId}:${t.title}:${tasks.length}`,
                  maxAttempts: t.maxAttempts ?? config.defaultTaskMaxAttempts,
                  dependsOn: [],
                });
                tasks.push(task);
                await recordMutationSideEffects(tx, {
                  tenantId, actor: auth, action: "created", targetType: "task", targetId: task.id,
                  correlationId, requestId, payload: { goal_id: goal.id, plan_id: planId, title: task.title },
                  subjectType: "task", subjectId: task.id,
                });
              }

              await recordMutationSideEffects(tx, {
                tenantId, actor: auth, action: "created", targetType: "plan", targetId: plan.id,
                correlationId, requestId, payload: { goal_id: goal.id, version, task_count: tasks.length },
                subjectType: "plan", subjectId: plan.id,
              });
              return { plan, tasks };
            });

            const responseBody = {
              ok: true,
              data: { plan: planSummary(result.plan), tasks: result.tasks.map(taskSummary) },
              requestId, correlationId,
            };
            await storeIdempotent(db, tenantId, auth.actorId, idem, 201, responseBody, "plan", result.plan.id);
            sendJson(res, 201, responseBody, baseHeaders);
            return;
          }
        }

        // --- POST /v1/plans/:id/tasks
        {
          const m = method === "POST" ? matchPath(pathname, "/v1/plans/:id/tasks") : null;
          if (m) {
            const { auth, tenantId } = await requireAuthAndTenant(req, identityProvider);
            const planId = m.params["id"]!;
            const body = await readJsonBody(req);
            const idem = getIdempotencyContext(req, `POST /v1/plans/${planId}/tasks`, body);
            const replay = await maybeReplayIdempotent(db, tenantId, auth.actorId, idem);
            if (replay) { sendJson(res, replay.status, replay.body, baseHeaders); return; }
            const input = parseTaskCreateBody(body);
            if (input.idempotencyKey) {
              const existing = await getTaskByIdempotencyKey(db, tenantId, input.idempotencyKey);
              if (existing) {
                sendJson(res, 200, { ok: true, data: { task: taskSummary(existing) }, requestId, correlationId }, baseHeaders);
                return;
              }
            }

            const result = await db.transaction(async (tx) => {
              const plan = await getPlanById(tx, tenantId, planId);
              if (!plan) throw new DomainError("NOT_FOUND", "Plan not found", 404);
              const goal = await getGoalById(tx, tenantId, plan.goal_id);
              if (!goal) throw new DomainError("NOT_FOUND", "Goal not found", 404);
              await assertActionBudget(tx, tenantId, goal, 1);
              await assertPolicyAllows(tx, auth, tenantId, { type: "task.create", riskLevel: input.riskLevel ?? "low", resource: `plan:${plan.id}` }, { kind: "goal", id: plan.goal_id });
              const task = await createTask(tx, {
                id: newId("task"),
                tenantId,
                goalId: plan.goal_id,
                planId: plan.id,
                title: input.title,
                description: input.description ?? "",
                type: input.type,
                status: "pending",
                priority: input.priority,
                requiredCapabilities: [],
                input: {},
                expectedOutput: {},
                policyContext: taskPolicyContext({ successCriteria: input.successCriteria, riskLevel: input.riskLevel }),
                idempotencyKey: input.idempotencyKey ?? `task:${plan.goal_id}:${plan.id}:${newId("k")}`,
                maxAttempts: input.maxAttempts ?? config.defaultTaskMaxAttempts,
                dependsOn: [],
              });
              await recordMutationSideEffects(tx, {
                tenantId, actor: auth, action: "created", targetType: "task", targetId: task.id,
                correlationId, requestId, payload: { goal_id: plan.goal_id, plan_id: plan.id, title: task.title },
                subjectType: "task", subjectId: task.id,
              });
              return task;
            });

            const responseBody = { ok: true, data: { task: taskSummary(result) }, requestId, correlationId };
            await storeIdempotent(db, tenantId, auth.actorId, idem, 201, responseBody, "task", result.id);
            sendJson(res, 201, responseBody, baseHeaders);
            return;
          }
        }

        // --- POST /v1/goals/:id/tasks (convenience: uses current/latest plan)
        {
          const m = method === "POST" ? matchPath(pathname, "/v1/goals/:id/tasks") : null;
          if (m) {
            const { auth, tenantId } = await requireAuthAndTenant(req, identityProvider);
            const goalId = m.params["id"]!;
            const body = await readJsonBody(req);
            const idem = getIdempotencyContext(req, `POST /v1/goals/${goalId}/tasks`, body);
            const replay = await maybeReplayIdempotent(db, tenantId, auth.actorId, idem);
            if (replay) { sendJson(res, replay.status, replay.body, baseHeaders); return; }
            const input = parseTaskCreateBody(body);
            if (input.idempotencyKey) {
              const existing = await getTaskByIdempotencyKey(db, tenantId, input.idempotencyKey);
              if (existing) {
                sendJson(res, 200, { ok: true, data: { task: taskSummary(existing) }, requestId, correlationId }, baseHeaders);
                return;
              }
            }

            const result = await db.transaction(async (tx) => {
              const goal = await getGoalById(tx, tenantId, goalId);
              if (!goal) throw new DomainError("NOT_FOUND", "Goal not found", 404);
              await assertActionBudget(tx, tenantId, goal, 1);
              await assertPolicyAllows(tx, auth, tenantId, { type: "task.create", riskLevel: input.riskLevel ?? "low", resource: `goal:${goalId}` }, { kind: "goal", id: goalId });
              let planId = goal.current_plan_id;
              if (!planId) {
                const plans = await listPlansByGoal(tx, tenantId, goalId);
                const last = plans[plans.length - 1];
                planId = last?.id ?? null;
              }
              if (!planId) throw new DomainError("VALIDATION_ERROR", "Goal has no plan; create a plan first", 400);
              const plan = await getPlanById(tx, tenantId, planId);
              if (!plan) throw new DomainError("NOT_FOUND", "Plan not found", 404);
              const task = await createTask(tx, {
                id: newId("task"),
                tenantId,
                goalId,
                planId,
                title: input.title,
                description: input.description ?? "",
                type: input.type,
                status: "pending",
                priority: input.priority,
                requiredCapabilities: [],
                input: {},
                expectedOutput: {},
                policyContext: taskPolicyContext({ successCriteria: input.successCriteria, riskLevel: input.riskLevel }),
                idempotencyKey: input.idempotencyKey ?? `task:${goalId}:${planId}:${newId("k")}`,
                maxAttempts: input.maxAttempts ?? config.defaultTaskMaxAttempts,
                dependsOn: [],
              });
              await recordMutationSideEffects(tx, {
                tenantId, actor: auth, action: "created", targetType: "task", targetId: task.id,
                correlationId, requestId, payload: { goal_id: goalId, plan_id: planId, title: task.title },
                subjectType: "task", subjectId: task.id,
              });
              return task;
            });

            const responseBody = { ok: true, data: { task: taskSummary(result) }, requestId, correlationId };
            await storeIdempotent(db, tenantId, auth.actorId, idem, 201, responseBody, "task", result.id);
            sendJson(res, 201, responseBody, baseHeaders);
            return;
          }
        }

        // --- POST /v1/tasks/:id/transition
        {
          const m = method === "POST" ? matchPath(pathname, "/v1/tasks/:id/transition") : null;
          if (m) {
            const { auth, tenantId } = await requireAuthAndTenant(req, identityProvider);
            const taskId = m.params["id"]!;
            const body = await readJsonBody(req);
            const idem = getIdempotencyContext(req, `POST /v1/tasks/${taskId}/transition`, body);
            const replay = await maybeReplayIdempotent(db, tenantId, auth.actorId, idem);
            if (replay) { sendJson(res, replay.status, replay.body, baseHeaders); return; }
            const toStatus = parseTransitionStatus(body, TASK_STATUSES, "task") as TaskStatus;

            const result = await db.transaction(async (tx) => {
              const task = await getTaskById(tx, tenantId, taskId);
              if (!task) throw new DomainError("NOT_FOUND", "Task not found", 404);
              const fromStatus = task.status as TaskStatus;
              let updated: TaskRow = task;
              if (fromStatus !== toStatus) {
                // One legal step per call, e.g. pending -> ready -> queued -> leased -> running.
                assertTaskTransition(fromStatus, toStatus);
                const row = await updateTaskStatus(tx, tenantId, taskId, toStatus);
                if (!row) throw new DomainError("NOT_FOUND", "Task not found", 404);
                updated = row;
                await recordMutationSideEffects(tx, {
                  tenantId, actor: auth, action: "transitioned", targetType: "task", targetId: task.id,
                  correlationId, requestId,
                  payload: { goal_id: task.goal_id, from_status: fromStatus, to_status: toStatus },
                  subjectType: "task", subjectId: task.id,
                });
              }
              return { task: updated, fromStatus, applied: fromStatus !== toStatus };
            });

            const responseBody = {
              ok: true,
              data: {
                task: taskSummary(result.task),
                transition: { from_status: result.fromStatus, to_status: toStatus, applied: result.applied },
              },
              requestId, correlationId,
            };
            await storeIdempotent(db, tenantId, auth.actorId, idem, 200, responseBody, "task", result.task.id);
            sendJson(res, 200, responseBody, baseHeaders);
            return;
          }
        }

        // --- POST /v1/tasks/:id/evidence
        {
          const m = method === "POST" ? matchPath(pathname, "/v1/tasks/:id/evidence") : null;
          if (m) {
            const { auth, tenantId } = await requireAuthAndTenant(req, identityProvider);
            const taskId = m.params["id"]!;
            const body = await readJsonBody(req);
            const idem = getIdempotencyContext(req, `POST /v1/tasks/${taskId}/evidence`, body);
            const replay = await maybeReplayIdempotent(db, tenantId, auth.actorId, idem);
            if (replay) { sendJson(res, replay.status, replay.body, baseHeaders); return; }
            const input = parseEvidenceBody(body);

            const result = await db.transaction(async (tx) => {
              const task = await getTaskById(tx, tenantId, taskId);
              if (!task) throw new DomainError("NOT_FOUND", "Task not found", 404);
              const contentHash = input.contentHash ?? payloadHash({ kind: input.kind, uri_ref: input.uriRef, task_id: taskId });
              const evidence = await insertEvidence(tx, {
                id: newId("evd"),
                tenantId,
                subjectType: "task",
                subjectId: taskId,
                kind: input.kind,
                uriRef: input.uriRef,
                contentHash,
                mimeType: input.mimeType ?? null,
                sizeBytes: input.sizeBytes ?? null,
                producerType: auth.actorType,
                producerId: auth.actorId,
                metadata: { ...(input.metadata ?? {}), task_status_at_capture: task.status },
              });
              await recordMutationSideEffects(tx, {
                tenantId, actor: auth, action: "attached", targetType: "evidence", targetId: evidence.id,
                correlationId, requestId,
                payload: { task_id: taskId, goal_id: task.goal_id, kind: evidence.kind, content_hash: evidence.content_hash },
                subjectType: "evidence", subjectId: evidence.id,
              });
              return evidence;
            });

            const responseBody = { ok: true, data: { evidence: evidenceSummary(result) }, requestId, correlationId };
            await storeIdempotent(db, tenantId, auth.actorId, idem, 201, responseBody, "evidence", result.id);
            sendJson(res, 201, responseBody, baseHeaders);
            return;
          }
        }

        // --- POST /v1/goals/:id/evidence
        {
          const m = method === "POST" ? matchPath(pathname, "/v1/goals/:id/evidence") : null;
          if (m) {
            const { auth, tenantId } = await requireAuthAndTenant(req, identityProvider);
            const goalId = m.params["id"]!;
            const body = await readJsonBody(req);
            const idem = getIdempotencyContext(req, `POST /v1/goals/${goalId}/evidence`, body);
            const replay = await maybeReplayIdempotent(db, tenantId, auth.actorId, idem);
            if (replay) { sendJson(res, replay.status, replay.body, baseHeaders); return; }
            const input = parseEvidenceBody(body);

            const result = await db.transaction(async (tx) => {
              const goal = await getGoalById(tx, tenantId, goalId);
              if (!goal) throw new DomainError("NOT_FOUND", "Goal not found", 404);
              const contentHash = input.contentHash ?? payloadHash({ kind: input.kind, uri_ref: input.uriRef, goal_id: goalId });
              const evidence = await insertEvidence(tx, {
                id: newId("evd"),
                tenantId,
                subjectType: "goal",
                subjectId: goalId,
                kind: input.kind,
                uriRef: input.uriRef,
                contentHash,
                mimeType: input.mimeType ?? null,
                sizeBytes: input.sizeBytes ?? null,
                producerType: auth.actorType,
                producerId: auth.actorId,
                metadata: { ...(input.metadata ?? {}), goal_status_at_capture: goal.status },
              });
              await recordMutationSideEffects(tx, {
                tenantId, actor: auth, action: "attached", targetType: "evidence", targetId: evidence.id,
                correlationId, requestId,
                payload: { goal_id: goalId, kind: evidence.kind, content_hash: evidence.content_hash },
                subjectType: "evidence", subjectId: evidence.id,
              });
              return evidence;
            });

            const responseBody = { ok: true, data: { evidence: evidenceSummary(result) }, requestId, correlationId };
            await storeIdempotent(db, tenantId, auth.actorId, idem, 201, responseBody, "evidence", result.id);
            sendJson(res, 201, responseBody, baseHeaders);
            return;
          }
        }

        // --- POST /v1/tasks/:id/evaluate
        {
          const m = method === "POST" ? matchPath(pathname, "/v1/tasks/:id/evaluate") : null;
          if (m) {
            const { auth, tenantId } = await requireAuthAndTenant(req, identityProvider);
            const taskId = m.params["id"]!;
            const body = await readJsonBody(req);
            const idem = getIdempotencyContext(req, `POST /v1/tasks/${taskId}/evaluate`, body);
            const replay = await maybeReplayIdempotent(db, tenantId, auth.actorId, idem);
            if (replay) { sendJson(res, replay.status, replay.body, baseHeaders); return; }
            const input = parseEvaluateBody(body);

            const result = await db.transaction(async (tx) => {
              const task = await getTaskById(tx, tenantId, taskId);
              if (!task) throw new DomainError("NOT_FOUND", "Task not found", 404);

              const evidence = await listEvidenceBySubject(tx, tenantId, "task", taskId);
              if (evidence.length === 0) {
                throw new DomainError("EVIDENCE_REQUIRED", "Task cannot be evaluated/completed without evidence", 409, { task_id: taskId });
              }

              // Deterministic evaluation: manual_attestation passes when evidence exists + decision=pass.
              // task_status passes when evidence exists and decision=pass (task status evidence is represented by captured evidence).
              const passed = input.decision === "pass";
              let updatedTask: TaskRow = task;
              let toStatus: TaskStatus;

              if (passed) {
                toStatus = "succeeded";
                if (task.status !== "succeeded" && task.status !== "verified") {
                  updatedTask = await transitionTaskBySteps(tx, tenantId, taskId, task.status as TaskStatus, "succeeded");
                } else {
                  updatedTask = task;
                }
              } else {
                // fail: prefer failed when possible, else blocked
                if (["running", "queued", "leased", "ready", "pending"].includes(task.status)) {
                  toStatus = "failed";
                  updatedTask = await transitionTaskBySteps(tx, tenantId, taskId, task.status as TaskStatus, "failed");
                } else if (task.status === "blocked") {
                  // blocked can't go to failed directly; keep blocked but record failure decision
                  updatedTask = task;
                  toStatus = "blocked";
                } else {
                  // terminal or unsupported transition (e.g. succeeded/verified -> failed)
                  throw new DomainError(
                    "INVALID_STATE_TRANSITION",
                    `Cannot evaluate task as fail from status ${task.status}`,
                    409,
                    { task_id: taskId, from: task.status, to: "failed" },
                  );
                }
              }

              const decision = await insertDecision(tx, {
                id: newId("dec"),
                tenantId,
                goalId: task.goal_id,
                planId: task.plan_id,
                taskId: task.id,
                actorType: auth.actorType,
                actorId: auth.actorId,
                decisionType: "task_evaluation",
                summary: passed ? "Task evaluation passed" : "Task evaluation failed",
                rationale: input.note ?? (passed ? "Deterministic evaluation passed with evidence" : "Deterministic evaluation failed"),
                inputRefs: evidence.map((e) => ({ type: "evidence", id: e.id, kind: e.kind })),
                output: {
                  criteria_type: input.criteriaType,
                  decision: input.decision,
                  passed,
                  evidence_count: evidence.length,
                  task_status_before: task.status,
                  task_status_after: updatedTask.status,
                },
              });

              await recordMutationSideEffects(tx, {
                tenantId, actor: auth, action: "evaluated", targetType: "task", targetId: task.id,
                correlationId, requestId,
                payload: {
                  goal_id: task.goal_id,
                  plan_id: task.plan_id,
                  decision_id: decision.id,
                  criteria_type: input.criteriaType,
                  passed,
                  task_status_before: task.status,
                  task_status_after: updatedTask.status,
                  evidence_count: evidence.length,
                },
                subjectType: "task", subjectId: task.id,
              });

              return { task: updatedTask, decision, evidenceCount: evidence.length, passed };
            });

            const responseBody = {
              ok: true,
              data: {
                task: taskSummary(result.task),
                evaluation: {
                  decision_id: result.decision.id,
                  passed: result.passed,
                  criteria_type: input.criteriaType,
                  evidence_count: result.evidenceCount,
                },
              },
              requestId,
              correlationId,
            };
            await storeIdempotent(db, tenantId, auth.actorId, idem, 200, responseBody, "task", result.task.id);
            sendJson(res, 200, responseBody, baseHeaders);
            return;
          }
        }

        // --- POST /v1/tasks/:id/evaluate/application (application use case: evaluateTask)
        {
          const m = method === "POST" ? matchPath(pathname, "/v1/tasks/:id/evaluate/application") : null;
          if (m) {
            const { auth, tenantId } = await requireAuthAndTenant(req, identityProvider);
            const taskId = m.params["id"]!;
            const body = await readJsonBody(req);
            const idem = getIdempotencyContext(req, `POST /v1/tasks/${taskId}/evaluate/application`, body);
            const replay = await maybeReplayIdempotent(db, tenantId, auth.actorId, idem);
            if (replay) { sendJson(res, replay.status, replay.body, baseHeaders); return; }
            const ports = createDbApplicationPorts(db, { tenantId, actorId: auth.actorId, actorType: auth.actorType });
            const result = await evaluateTask(
              { tasks: ports.tasks, evidence: ports.evidence, outbox: ports.outbox, clock: ports.clock, ids: ports.ids, uow: ports.uow },
              { tenant_id: tenantId, task_id: taskId, evaluated_by: auth.actorId },
            );
            const taskRow = await getTaskById(db, tenantId, taskId);
            if (!taskRow) throw new DomainError("INTERNAL_ERROR", "Task not persisted", 500);
            await recordCeoDecision(db, {
              tenantId, actor: auth, decisionType: "task_evaluation",
              summary: `Task ${taskId} evaluated as ${result.task.status}`,
              goalId: result.task.goal_id, taskId,
              output: { task_status: result.task.status, evaluation_status: result.evaluation.status },
            });
            await recordAuditOnly(db, {
              tenantId, actor: auth, action: "evaluated", targetType: "task", targetId: taskId,
              correlationId, requestId,
              payload: { engine: "application", status: result.task.status, evaluation: result.evaluation.status },
            });
            const responseBody = {
              ok: true,
              data: { task: taskSummary(taskRow), evaluation: result.evaluation },
              requestId, correlationId,
            };
            await storeIdempotent(db, tenantId, auth.actorId, idem, 200, responseBody, "task", taskId);
            sendJson(res, 200, responseBody, baseHeaders);
            return;
          }
        }

        // --- POST /v1/goals/:id/evaluate/application (application use case: evaluateGoal)
        {
          const m = method === "POST" ? matchPath(pathname, "/v1/goals/:id/evaluate/application") : null;
          if (m) {
            const { auth, tenantId } = await requireAuthAndTenant(req, identityProvider);
            const goalId = m.params["id"]!;
            const body = await readJsonBody(req);
            const idem = getIdempotencyContext(req, `POST /v1/goals/${goalId}/evaluate/application`, body);
            const replay = await maybeReplayIdempotent(db, tenantId, auth.actorId, idem);
            if (replay) { sendJson(res, replay.status, replay.body, baseHeaders); return; }
            const ports = createDbApplicationPorts(db, { tenantId, actorId: auth.actorId, actorType: auth.actorType });
            const result = await evaluateGoal(
              { goals: ports.goals, tasks: ports.tasks, plans: ports.plans, evidence: ports.evidence, outbox: ports.outbox, clock: ports.clock, ids: ports.ids, uow: ports.uow },
              { tenant_id: tenantId, goal_id: goalId, evaluated_by: auth.actorId },
            );
            const goalRow = await getGoalById(db, tenantId, goalId);
            if (!goalRow) throw new DomainError("INTERNAL_ERROR", "Goal not persisted", 500);
            await recordCeoDecision(db, {
              tenantId, actor: auth, decisionType: "goal_evaluation",
              summary: `Goal ${goalId} evaluated as ${result.goal.status}`,
              goalId,
              output: { goal_status: result.goal.status, task_summary: result.task_summary },
            });
            await recordAuditOnly(db, {
              tenantId, actor: auth, action: "evaluated", targetType: "goal", targetId: goalId,
              correlationId, requestId,
              payload: { engine: "application", status: result.goal.status, task_summary: result.task_summary },
            });
            const responseBody = {
              ok: true,
              data: { goal: goalSummary(goalRow), evaluation: result.evaluation, task_summary: result.task_summary },
              requestId, correlationId,
            };
            await storeIdempotent(db, tenantId, auth.actorId, idem, 200, responseBody, "goal", goalId);
            sendJson(res, 200, responseBody, baseHeaders);
            return;
          }
        }

        // --- POST /v1/goals/:id/replan (application use case: replanGoal)
        {
          const m = method === "POST" ? matchPath(pathname, "/v1/goals/:id/replan") : null;
          if (m) {
            const { auth, tenantId } = await requireAuthAndTenant(req, identityProvider);
            await requireRole(db, auth, tenantId, ["owner", "admin"], "goals.replan");
            const goalId = m.params["id"]!;
            const body = await readJsonBody(req);
            const idem = getIdempotencyContext(req, `POST /v1/goals/${goalId}/replan`, body);
            const replay = await maybeReplayIdempotent(db, tenantId, auth.actorId, idem);
            if (replay) { sendJson(res, replay.status, replay.body, baseHeaders); return; }
            const o = asObject(body);
            const summary = asOptionalString(o["summary"], "summary") ?? asOptionalString(o["rationale"], "rationale");
            const existingGoal = await getGoalById(db, tenantId, goalId);
            if (!existingGoal) throw new DomainError("NOT_FOUND", "Goal not found", 404);
            const existingPlans = await listPlansByGoal(db, tenantId, goalId);
            const replansUsed = existingPlans.filter((plan) => plan.trigger === "replan").length;
            if (replansUsed >= config.defaultMaxReplans) {
              throw new DomainError(
                "MAX_REPLANS_EXCEEDED",
                `Goal reached max_replans (${config.defaultMaxReplans})`,
                409,
                { goal_id: goalId, max_replans: config.defaultMaxReplans, replans_used: replansUsed },
              );
            }
            const autonomyLevel = goalAutonomyLevel(existingGoal.constraints);
            if (autonomyLevel !== "autonomous") {
              const approvedApprovals = await listApprovalRequests(db, { tenantId, status: "approved", limit: 100 });
              const now = nowIso();
              const usable = approvedApprovals.find((approval) =>
                approval.subject_id === goalId &&
                approval.action_type === "goal.replan" &&
                (approval.expires_at === null || approval.expires_at > now),
              );
              if (!usable) {
                throw new DomainError(
                  "APPROVAL_REQUIRED",
                  `Replan requires an approved approval (autonomy_level=${autonomyLevel})`,
                  409,
                  { approval_action: "goal.replan", autonomy_level: autonomyLevel },
                );
              }
            }
            const ports = createDbApplicationPorts(db, { tenantId, actorId: auth.actorId, actorType: auth.actorType });
            const result = await replanGoal(
              { goals: ports.goals, plans: ports.plans, outbox: ports.outbox, clock: ports.clock, ids: ports.ids, uow: ports.uow },
              {
                tenant_id: tenantId,
                goal_id: goalId,
                requested_by: auth.actorId,
                ...(summary !== undefined ? { summary } : {}),
              },
            );
            const goalRow = await getGoalById(db, tenantId, goalId);
            const planRow = await getPlanById(db, tenantId, result.new_plan.plan_id);
            if (!goalRow || !planRow) throw new DomainError("INTERNAL_ERROR", "Replan persistence failed", 500);
            await recordCeoDecision(db, {
              tenantId, actor: auth, decisionType: "goal_replan",
              summary: `Goal ${goalId} replanned into plan v${planRow.version}`,
              goalId, planId: planRow.id,
              ...(summary !== undefined ? { rationale: summary } : {}),
              output: { superseded_plan_ids: result.superseded_plan_ids },
            });
            await recordAuditOnly(db, {
              tenantId, actor: auth, action: "replanned", targetType: "goal", targetId: goalId,
              correlationId, requestId,
              payload: { engine: "application", new_plan_id: planRow.id, superseded_plan_ids: result.superseded_plan_ids },
            });
            const responseBody = {
              ok: true,
              data: { goal: goalSummary(goalRow), plan: planSummary(planRow), superseded_plan_ids: result.superseded_plan_ids },
              requestId, correlationId,
            };
            await storeIdempotent(db, tenantId, auth.actorId, idem, 201, responseBody, "goal", goalId);
            sendJson(res, 201, responseBody, baseHeaders);
            return;
          }
        }

        // --- POST /v1/policies/evaluate (dry-run policy decision)
        if (method === "POST" && pathname === "/v1/policies/evaluate") {
          const { auth, tenantId } = await requireAuthAndTenant(req, identityProvider);
          const body = await readJsonBody(req);
          const o = asObject(body);
          const actionInput = o["action"] !== undefined ? asObject(o["action"], "action") : o;
          const actionType = asString(actionInput["type"], "action.type");
          const targetTenant = asOptionalString(actionInput["tenant_id"], "action.tenant_id");
          const riskRaw = asOptionalString(actionInput["risk_level"], "action.risk_level") ?? "low";
          if (!["low", "medium", "high"].includes(riskRaw)) {
            throw new DomainError("VALIDATION_ERROR", "action.risk_level invalid", 400);
          }
          const category = asOptionalString(actionInput["category"], "action.category");
          const resource = asOptionalString(actionInput["resource"], "action.resource");
          const evaluation = evaluatePolicy(
            {
              type: actionType,
              tenantId: targetTenant ?? tenantId,
              riskLevel: riskRaw as PolicyRisk,
              ...(category !== undefined ? { category } : {}),
              ...(actionInput["high_impact"] === true ? { highImpact: true } : {}),
              ...(resource !== undefined ? { resource } : {}),
            },
            {
              auth: { tenantId: auth.tenantId, actorId: auth.actorId, actorType: auth.actorType, authMode: auth.authMode },
              channel: "internal",
            },
          );
          sendJson(res, 200, { ok: true, data: evaluation, requestId, correlationId }, baseHeaders);
          return;
        }

        // --- POST /v1/approvals (application use case: requestApproval)
        if (method === "POST" && pathname === "/v1/approvals") {
          const { auth, tenantId } = await requireAuthAndTenant(req, identityProvider);
          const body = await readJsonBody(req);
          const idem = getIdempotencyContext(req, "POST /v1/approvals", body);
          const replay = await maybeReplayIdempotent(db, tenantId, auth.actorId, idem);
          if (replay) { sendJson(res, replay.status, replay.body, baseHeaders); return; }
          const o = asObject(body);
          const goalId = asOptionalString(o["goal_id"], "goal_id");
          const taskId = asOptionalString(o["task_id"], "task_id");
          const reason = asString(o["reason"], "reason");
          const action = asOptionalString(o["action"], "action") ?? "approval.request";
          const riskRaw = asOptionalString(o["risk_level"], "risk_level") ?? "medium";
          if (!["low", "medium", "high"].includes(riskRaw)) {
            throw new DomainError("VALIDATION_ERROR", "risk_level invalid", 400);
          }
          const riskLevel = riskRaw as "low" | "medium" | "high";
          const expiresAtRaw = asOptionalString(o["expires_at"], "expires_at");
          const expiresInMs = typeof o["expires_in_ms"] === "number" && Number.isInteger(o["expires_in_ms"]) && o["expires_in_ms"] > 0
            ? (o["expires_in_ms"] as number)
            : undefined;
          if (expiresAtRaw !== undefined && expiresInMs !== undefined) {
            throw new DomainError("VALIDATION_ERROR", "provide expires_at or expires_in_ms, not both", 400);
          }
          const expiresAt = expiresAtRaw ?? (expiresInMs !== undefined ? new Date(Date.now() + expiresInMs).toISOString() : undefined);
          if (expiresAt !== undefined && new Date(expiresAt).getTime() <= Date.now()) {
            throw new DomainError("VALIDATION_ERROR", "expires_at must be in the future", 400);
          }
          const ports = createDbApplicationPorts(db, {
            tenantId, actorId: auth.actorId, actorType: auth.actorType,
            approvalAction: action, approvalRiskLevel: riskLevel,
          });
          const result = await requestApproval(
            { approvals: ports.approvals, goals: ports.goals, tasks: ports.tasks, policy: ports.policy, outbox: ports.outbox, clock: ports.clock, ids: ports.ids, uow: ports.uow },
            {
              tenant_id: tenantId,
              reason,
              requested_by: auth.actorId,
              action,
              risk_level: riskLevel,
              ...(goalId !== undefined ? { goal_id: goalId } : {}),
              ...(taskId !== undefined ? { task_id: taskId } : {}),
              ...(expiresAt !== undefined ? { expires_at: expiresAt } : {}),
            },
          );
          const row = await getApprovalRequestById(db, tenantId, result.approval.approval_request_id);
          if (!row) throw new DomainError("INTERNAL_ERROR", "Approval request not persisted", 500);
          await recordCeoDecision(db, {
            tenantId, actor: auth, decisionType: "approval_request",
            summary: `Approval requested for ${action}`,
            ...(goalId !== undefined ? { goalId } : {}),
            ...(taskId !== undefined ? { taskId } : {}),
            output: { approval_id: row.id, policy_reason: result.policy_reason, risk_level: riskLevel },
          });
          await recordAuditOnly(db, {
            tenantId, actor: auth, action: "requested", targetType: "approval", targetId: row.id,
            correlationId, requestId,
            payload: { goal_id: goalId ?? null, task_id: taskId ?? null, action, policy_reason: result.policy_reason },
          });
          const responseBody = {
            ok: true,
            data: {
              approval: {
                id: row.id,
                tenant_id: row.tenant_id,
                status: row.status,
                reason,
                requested_by: row.requested_by,
                action_type: row.action_type,
                risk_level: row.risk_level,
                subject_type: row.subject_type,
                subject_id: row.subject_id,
                goal_id: goalId ?? null,
                task_id: taskId ?? null,
                payload_hash: row.payload_hash,
                created_at: row.created_at,
              },
              policy_reason: result.policy_reason,
              binding_hash: result.binding_hash,
            },
            requestId, correlationId,
          };
          await storeIdempotent(db, tenantId, auth.actorId, idem, 201, responseBody, "approval", row.id);
          sendJson(res, 201, responseBody, baseHeaders);
          return;
        }

        // --- POST /v1/approvals/:id/decision (security approval helpers)
        {
          const m = method === "POST" ? matchPath(pathname, "/v1/approvals/:id/decision") : null;
          if (m) {
            const { auth, tenantId } = await requireAuthAndTenant(req, identityProvider);
            await requireRole(db, auth, tenantId, ["owner", "admin"], "approvals.decide");
            const approvalId = m.params["id"]!;
            const body = await readJsonBody(req);
            const idem = getIdempotencyContext(req, `POST /v1/approvals/${approvalId}/decision`, body);
            const replay = await maybeReplayIdempotent(db, tenantId, auth.actorId, idem);
            if (replay) { sendJson(res, replay.status, replay.body, baseHeaders); return; }
            const o = asObject(body);
            const decisionRaw = asString(o["decision"], "decision");
            if (!["approve", "approved", "reject", "rejected"].includes(decisionRaw)) {
              throw new DomainError("VALIDATION_ERROR", "decision must be approve|reject", 400);
            }
            const decision: "approve" | "reject" =
              decisionRaw === "approve" || decisionRaw === "approved" ? "approve" : "reject";
            const decisionPayloadHash = asString(o["payload_hash"], "payload_hash");
            const reason = asOptionalString(o["reason"], "reason");
            // Decision, flow continuation and audit/outbox side effects share one transaction.
            const result = await db.transaction(async (tx) => {
              const store = createDbApprovalStore(txAsTransactionalDb(tx));
              const decided = decision === "approve"
                ? await approveApprovalRequest(store, {
                    tenantId, requestId: approvalId, actorId: auth.actorId,
                    payloadHash: decisionPayloadHash, ...(reason !== undefined ? { reason } : {}),
                  })
                : await rejectApprovalRequest(store, {
                    tenantId, requestId: approvalId, actorId: auth.actorId,
                    payloadHash: decisionPayloadHash, ...(reason !== undefined ? { reason } : {}),
                  });
              await continueApprovalSubject(tx, {
                tenantId, approvalId, decision, actor: auth, correlationId, requestId,
                approval: { subjectType: decided.request.subjectType, subjectId: decided.request.subjectId },
              });
              await recordCeoDecision(tx, {
                tenantId, actor: auth, decisionType: "approval_decision",
                summary: `Approval ${approvalId} ${decided.decision.decision}`,
                output: { decision: decided.decision.decision, request_status: decided.request.status },
              });
              await recordMutationSideEffects(tx, {
                tenantId, actor: auth, action: "decided", targetType: "approval", targetId: approvalId,
                correlationId, requestId,
                payload: { decision: decided.decision.decision, decision_id: decided.decision.id, request_status: decided.request.status },
                subjectType: "approval", subjectId: approvalId,
              });
              return decided;
            });
            const responseBody = {
              ok: true,
              data: {
                approval: {
                  id: result.request.id,
                  tenant_id: result.request.tenantId,
                  status: result.request.status,
                  decided_by: result.decision.actorId,
                  decision_reason: result.decision.reason,
                  payload_hash: result.request.payloadHash,
                  decided_at: result.decision.createdAt,
                },
                decision: {
                  id: result.decision.id,
                  decision: result.decision.decision,
                  actor_id: result.decision.actorId,
                  reason: result.decision.reason,
                  created_at: result.decision.createdAt,
                },
              },
              requestId, correlationId,
            };
            await storeIdempotent(db, tenantId, auth.actorId, idem, 200, responseBody, "approval", approvalId);
            sendJson(res, 200, responseBody, baseHeaders);
            return;
          }
        }

        // --- POST /v1/tasks/:id/lease (worker acquires the task)
        {
          const m = method === "POST" ? matchPath(pathname, "/v1/tasks/:id/lease") : null;
          if (m) {
            const { auth, tenantId } = await requireAuthAndTenant(req, identityProvider);
            const taskId = m.params["id"]!;
            const o = asObject(await readJsonBody(req));
            const workerId = asString(o["worker_id"], "worker_id");
            const leaseMs = typeof o["lease_ms"] === "number" && Number.isInteger(o["lease_ms"]) && o["lease_ms"] > 0 ? (o["lease_ms"] as number) : 60_000;
            const result = await db.transaction(async (tx) => {
              const task = await getTaskById(tx, tenantId, taskId);
              if (!task) throw new DomainError("NOT_FOUND", "Task not found", 404);
              if (task.status !== "queued") {
                throw new DomainError("INVALID_STATE_TRANSITION", `Task must be queued to lease (got ${task.status})`, 409);
              }
              const now = nowIso();
              const leaseId = newId("lease");
              const leaseExpiresAt = new Date(Date.parse(now) + leaseMs).toISOString();
              const leased = await setTaskLease(tx, {
                tenantId, taskId, workerId, leaseId,
                leaseExpiresAt,
                fromStatus: "queued", toStatus: "leased", updatedAt: now,
              });
              if (!leased) throw new DomainError("CONFLICT", "Task lease lost", 409);
              await recordMutationSideEffects(tx, {
                tenantId, actor: auth, action: "leased", targetType: "task", targetId: taskId,
                correlationId, requestId, payload: { worker_id: workerId, attempt_no: task.attempt_count + 1, lease_id: leaseId },
                subjectType: "task", subjectId: taskId,
              });
              const fresh = await getTaskById(tx, tenantId, taskId);
              return { task: fresh ?? task, lease: { lease_id: leaseId, expires_at: leaseExpiresAt } };
            });
            sendJson(res, 200, { ok: true, data: { task: taskSummary(result.task), lease: result.lease }, requestId, correlationId }, baseHeaders);
            return;
          }
        }

        // --- POST /v1/tasks/:id/report (worker reports the attempt outcome)
        {
          const m = method === "POST" ? matchPath(pathname, "/v1/tasks/:id/report") : null;
          if (m) {
            const { auth, tenantId } = await requireAuthAndTenant(req, identityProvider);
            const taskId = m.params["id"]!;
            const o = asObject(await readJsonBody(req));
            const reportStatus = asString(o["status"], "status");
            if (!["succeeded", "failed", "cancelled", "timed_out"].includes(reportStatus)) {
              throw new DomainError("VALIDATION_ERROR", "status must be succeeded|failed|cancelled|timed_out", 400);
            }
            const output = o["output"] && typeof o["output"] === "object" && !Array.isArray(o["output"]) ? (o["output"] as Record<string, unknown>) : undefined;
            const errorCode = asOptionalString(o["error_code"], "error_code");
            const errorText = asOptionalString(o["error_text"], "error_text");
            const result = await db.transaction(async (tx) => {
              const task = await getTaskById(tx, tenantId, taskId);
              if (!task) throw new DomainError("NOT_FOUND", "Task not found", 404);
              const attemptNo = task.attempt_count + 1;
              const attempt = await recordTaskAttempt(tx, {
                id: newId("attempt"), tenantId, taskId, attemptNo,
                ...(task.assigned_worker_id !== null ? { workerId: task.assigned_worker_id } : {}),
                status: reportStatus as "succeeded" | "failed" | "cancelled" | "timed_out",
                ...(output !== undefined ? { outputSnapshot: output } : {}),
                ...(errorCode !== undefined ? { errorCode } : {}),
                ...(errorText !== undefined ? { errorText } : {}),
                startedAt: task.updated_at,
              });
              const nextTaskStatus: TaskStatus = reportStatus === "succeeded" ? "succeeded" : reportStatus === "cancelled" ? "cancelled" : "failed";
              await transitionTaskBySteps(tx, tenantId, taskId, task.status as TaskStatus, nextTaskStatus);
              await releaseTaskLease(tx, { tenantId, taskId, status: nextTaskStatus, attemptCount: attemptNo });
              await recordMutationSideEffects(tx, {
                tenantId, actor: auth, action: "reported", targetType: "task", targetId: taskId,
                correlationId, requestId,
                payload: { attempt_no: attemptNo, report_status: reportStatus, exhausted: attemptNo >= task.max_attempts },
                subjectType: "task", subjectId: taskId,
              });
              const fresh = await getTaskById(tx, tenantId, taskId);
              return { task: fresh ?? task, attempt };
            });
            sendJson(res, 200, { ok: true, data: { task: taskSummary(result.task), attempt: result.attempt }, requestId, correlationId }, baseHeaders);
            return;
          }
        }

        // --- POST /v1/tasks/:id/retry
        {
          const m = method === "POST" ? matchPath(pathname, "/v1/tasks/:id/retry") : null;
          if (m) {
            const { auth, tenantId } = await requireAuthAndTenant(req, identityProvider);
            const taskId = m.params["id"]!;
            const task = await getTaskById(db, tenantId, taskId);
            if (!task) throw new DomainError("NOT_FOUND", "Task not found", 404);
            if (task.status !== "failed") throw new DomainError("INVALID_STATE_TRANSITION", `Task must be failed to retry (got ${task.status})`, 409);
            if (task.attempt_count >= task.max_attempts) {
              throw new DomainError("MAX_ATTEMPTS_EXCEEDED", `Task reached max_attempts (${task.max_attempts})`, 409, { max_attempts: task.max_attempts, attempt_count: task.attempt_count });
            }
            const updated = await updateTaskStatus(db, tenantId, taskId, "ready");
            await db.transaction(async (tx) => {
              await recordMutationSideEffects(tx, {
                tenantId, actor: auth, action: "retried", targetType: "task", targetId: taskId,
                correlationId, requestId, payload: { attempt_count: task.attempt_count },
                subjectType: "task", subjectId: taskId,
              });
            });
            sendJson(res, 200, { ok: true, data: { task: updated ? taskSummary(updated) : null }, requestId, correlationId }, baseHeaders);
            return;
          }
        }

        // --- POST /v1/tasks/:id/cancel
        {
          const m = method === "POST" ? matchPath(pathname, "/v1/tasks/:id/cancel") : null;
          if (m) {
            const { auth, tenantId } = await requireAuthAndTenant(req, identityProvider);
            const taskId = m.params["id"]!;
            const task = await getTaskById(db, tenantId, taskId);
            if (!task) throw new DomainError("NOT_FOUND", "Task not found", 404);
            if (!canTransitionTask(task.status as TaskStatus, "cancelled")) {
              throw new DomainError("INVALID_STATE_TRANSITION", `Task cannot be cancelled from ${task.status}`, 409);
            }
            await releaseTaskLease(db, { tenantId, taskId, status: "cancelled", attemptCount: task.attempt_count });
            await db.transaction(async (tx) => {
              await recordMutationSideEffects(tx, {
                tenantId, actor: auth, action: "cancelled", targetType: "task", targetId: taskId,
                correlationId, requestId, payload: { from_status: task.status },
                subjectType: "task", subjectId: taskId,
              });
            });
            const fresh = await getTaskById(db, tenantId, taskId);
            sendJson(res, 200, { ok: true, data: { task: fresh ? taskSummary(fresh) : null }, requestId, correlationId }, baseHeaders);
            return;
          }
        }

        // --- POST /v1/outbox/:id/reprocess (requeue a dead-lettered event)
        {
          const m = method === "POST" ? matchPath(pathname, "/v1/outbox/:id/reprocess") : null;
          if (m) {
            const { auth, tenantId } = await requireAuthAndTenant(req, identityProvider);
            await requireRole(db, auth, tenantId, ["owner", "admin"], "outbox.reprocess");
            const outboxId = m.params["id"]!;
            const idem = getIdempotencyContext(req, `POST /v1/outbox/${outboxId}/reprocess`, {});
            const replay = await maybeReplayIdempotent(db, tenantId, auth.actorId, idem);
            if (replay) { sendJson(res, replay.status, replay.body, baseHeaders); return; }
            const requeued = await requeueOutboxEvent(db, { tenantId, id: outboxId });
            if (!requeued) {
              throw new DomainError("NOT_FOUND", "Outbox event not found or not requeueable", 404);
            }
            await recordAuditOnly(db, {
              tenantId, actor: auth, action: "reprocessed", targetType: "outbox_event", targetId: outboxId,
              correlationId, requestId,
              payload: { status: requeued.status, attempts: requeued.attempts },
            });
            const reprocessBody = {
              ok: true,
              data: { outbox_event: { id: requeued.id, status: requeued.status, attempts: requeued.attempts } },
              requestId, correlationId,
            };
            await storeIdempotent(db, tenantId, auth.actorId, idem, 200, reprocessBody, "outbox_event", outboxId);
            sendJson(res, 200, reprocessBody, baseHeaders);
            return;
          }
        }

        // --- GET /v1/audit?tenant=...
        if (method === "GET" && pathname === "/v1/audit") {
          const tenantFromQuery = url.searchParams.get("tenant") ?? undefined;
          const { tenantId } = await requireAuthAndTenant(req, identityProvider, { tenantFromQuery });
          const events = await listAuditEventsByTenant(db, tenantId);
          sendJson(res, 200, {
            ok: true,
            data: events.map((e) => ({
              id: e.id,
              tenant_id: e.tenant_id,
              occurred_at: e.occurred_at,
              actor_type: e.actor_type,
              actor_id: e.actor_id,
              action: e.action,
              target_type: e.target_type,
              target_id: e.target_id,
              authorization: e.authorization,
              outcome: e.outcome,
              correlation_id: e.correlation_id,
              causation_id: e.causation_id,
              request_id: e.request_id,
              payload: e.payload,
            })),
            requestId,
            correlationId,
          }, baseHeaders);
          return;
        }

        // Known /v1 prefix but no route
        sendJson(res, 404, { ok: false, error: { code: "NOT_FOUND", message: "Route not found" }, requestId, correlationId }, baseHeaders);
        return;
      }

      sendJson(res, 404, { ok: false, error: { code: "NOT_FOUND", message: "Route not found" }, requestId, correlationId }, baseHeaders);
    } catch (err) {
      const { status, body } = errBody(err, requestId, correlationId);
      if (status >= 500) {
        logger.error("request_error", { requestId, correlationId, err, method: req.method, url: req.url });
      } else {
        logger.warn("request_rejected", { requestId, correlationId, status, method: req.method, url: req.url, err: err instanceof Error ? err.message : String(err) });
      }
      if (!res.headersSent) {
        sendJson(res, status, body, baseHeaders);
      } else {
        res.end();
      }
    } finally {
      const durationMs = Date.now() - startedAt;
      logger.info("http_request", { method: req.method, url: req.url, statusCode: res.statusCode, durationMs, requestId, correlationId });
    }
  });

  return { server, config, getDb };
}

export async function startServer(options: ApiServerOptions = {}): Promise<StartedApiServer> {
  const config = options.config ?? loadConfig(process.env);
  let db = options.db ?? null;
  let ownsDb = false;
  if (!db) {
    db = await openDb(config);
    await migrateDb(db);
    ownsDb = true;
  }
  const { server, getDb } = createApiServer({ ...options, config, db });
  const port = options.port ?? config.port;
  const host = options.host ?? "127.0.0.1";

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  const url = `http://${host}:${actualPort}`;

  let workerHandle: StartedOutboxWorker | null = null;
  if (options.worker) {
    workerHandle = await startOutboxWorker({
      db,
      ...(options.worker.workerId !== undefined ? { workerId: options.worker.workerId } : {}),
      ...(options.worker.pollIntervalMs !== undefined ? { pollIntervalMs: options.worker.pollIntervalMs } : {}),
      ...(options.worker.sweepIntervalMs !== undefined ? { sweepIntervalMs: options.worker.sweepIntervalMs } : {}),
    });
  }

  return {
    server,
    port: actualPort,
    url,
    get db() {
      return (getDb() ?? db) as AnyDb;
    },
    worker: workerHandle,
    close: async () => {
      if (workerHandle) {
        await workerHandle.stop();
        workerHandle = null;
      }
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      if (ownsDb && db) {
        await db.close();
      }
    },
  };
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  return entry.endsWith("main.ts") || entry.endsWith("main.js");
}

async function main(): Promise<void> {
  const config = loadConfig(process.env);
  // Eager open db so migrations run on boot.
  const db = await openDb(config);
  await migrateDb(db);
  const workerEnabled = process.env["AXYRON_WORKER_IN_PROCESS"] === "1";
  const readPositiveInt = (raw: string | undefined, fallback: number): number => {
    const n = raw === undefined ? fallback : Number(raw);
    return Number.isInteger(n) && n > 0 ? n : fallback;
  };
  const started = await startServer({
    config,
    db,
    port: config.port,
    host: "0.0.0.0",
    ...(workerEnabled
      ? {
          worker: {
            pollIntervalMs: readPositiveInt(process.env["AXYRON_WORKER_POLL_INTERVAL_MS"], 1000),
            sweepIntervalMs: readPositiveInt(process.env["AXYRON_WORKER_SWEEP_INTERVAL_MS"], 60_000),
          },
        }
      : {}),
  });
  const logger = createLogger({ level: config.logLevel, service: "control-plane-api" });
  logger.info("server_started", { url: started.url, dbProfile: config.dbProfile, env: config.appEnv });

  const shutdown = async (signal: string) => {
    logger.info("server_shutdown", { signal });
    await started.close();
    await db.close();
    process.exit(0);
  };

  process.on("SIGINT", () => { void shutdown("SIGINT"); });
  process.on("SIGTERM", () => { void shutdown("SIGTERM"); });
}

if (isMainModule()) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
