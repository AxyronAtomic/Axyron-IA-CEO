import { assertNonEmpty, assertTenantId, DomainError } from "./primitives.ts";
import type { Priority, RiskLevel, TenantId, UserId } from "./primitives.ts";
import { validateSuccessCriteria } from "./criteria.ts";
import type { SuccessCriterion } from "./criteria.ts";

export interface CreateGoalCommand {
  tenant_id: TenantId;
  title: string;
  description?: string;
  priority?: Priority;
  risk_level?: RiskLevel;
  success_criteria: unknown;
  created_by: UserId;
}

export interface CreatePlanCommand {
  tenant_id: TenantId;
  goal_id: string;
  summary?: string;
  created_by: UserId;
}

export interface CreateTaskCommand {
  tenant_id: TenantId;
  plan_id: string;
  goal_id: string;
  title: string;
  description?: string;
  priority?: Priority;
  risk_level?: RiskLevel;
  success_criteria: unknown;
  created_by: UserId;
}

export interface AttachEvidenceCommand {
  tenant_id: TenantId;
  task_id?: string;
  goal_id?: string;
  kind: string;
  source: string;
  payload: unknown;
  created_by: UserId;
}

export interface RequestApprovalCommand {
  tenant_id: TenantId;
  goal_id?: string;
  task_id?: string;
  reason: string;
  requested_by: UserId;
}

export interface DecideApprovalCommand {
  tenant_id: TenantId;
  approval_request_id: string;
  decision: "approved" | "rejected";
  decided_by: UserId;
  reason?: string;
}

const PRIORITIES = new Set(["low", "normal", "high", "critical"]);
const RISK_LEVELS = new Set(["low", "medium", "high"]);
const EVIDENCE_KINDS = new Set(["manual_attestation", "artifact", "task_status", "note", "http_check", "metric"]);

export function normalizePriority(value: unknown, fallback: Priority = "normal"): Priority {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value !== "string" || !PRIORITIES.has(value)) {
    throw new DomainError("VALIDATION_ERROR", "priority is invalid", 400);
  }
  return value as Priority;
}

export function normalizeRiskLevel(value: unknown, fallback: RiskLevel = "low"): RiskLevel {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value !== "string" || !RISK_LEVELS.has(value)) {
    throw new DomainError("VALIDATION_ERROR", "risk_level is invalid", 400);
  }
  return value as RiskLevel;
}

export function validateCreateGoalCommand(cmd: CreateGoalCommand): { success_criteria: SuccessCriterion[]; priority: Priority; risk_level: RiskLevel } {
  assertTenantId(cmd.tenant_id);
  assertNonEmpty(cmd.title, "title");
  assertNonEmpty(cmd.created_by, "created_by");
  const success_criteria = validateSuccessCriteria(cmd.success_criteria);
  const priority = normalizePriority(cmd.priority);
  const risk_level = normalizeRiskLevel(cmd.risk_level);
  if (cmd.description !== undefined && typeof cmd.description !== "string") {
    throw new DomainError("VALIDATION_ERROR", "description must be string", 400);
  }
  return { success_criteria, priority, risk_level };
}

export function validateCreatePlanCommand(cmd: CreatePlanCommand): void {
  assertTenantId(cmd.tenant_id);
  assertNonEmpty(cmd.goal_id, "goal_id");
  assertNonEmpty(cmd.created_by, "created_by");
  if (cmd.summary !== undefined && typeof cmd.summary !== "string") {
    throw new DomainError("VALIDATION_ERROR", "summary must be string", 400);
  }
}

export function validateCreateTaskCommand(cmd: CreateTaskCommand): { success_criteria: SuccessCriterion[]; priority: Priority; risk_level: RiskLevel } {
  assertTenantId(cmd.tenant_id);
  assertNonEmpty(cmd.goal_id, "goal_id");
  assertNonEmpty(cmd.plan_id, "plan_id");
  assertNonEmpty(cmd.title, "title");
  assertNonEmpty(cmd.created_by, "created_by");
  const success_criteria = validateSuccessCriteria(cmd.success_criteria);
  const priority = normalizePriority(cmd.priority);
  const risk_level = normalizeRiskLevel(cmd.risk_level);
  if (cmd.description !== undefined && typeof cmd.description !== "string") {
    throw new DomainError("VALIDATION_ERROR", "description must be string", 400);
  }
  return { success_criteria, priority, risk_level };
}

export function validateAttachEvidenceCommand(cmd: AttachEvidenceCommand): { payload: Record<string, unknown> } {
  assertTenantId(cmd.tenant_id);
  assertNonEmpty(cmd.created_by, "created_by");
  assertNonEmpty(cmd.kind, "kind");
  assertNonEmpty(cmd.source, "source");
  if (!EVIDENCE_KINDS.has(cmd.kind)) {
    throw new DomainError("VALIDATION_ERROR", "evidence kind is invalid", 400);
  }
  if (!cmd.task_id && !cmd.goal_id) {
    throw new DomainError("VALIDATION_ERROR", "task_id or goal_id is required", 400);
  }
  if (!cmd.payload || typeof cmd.payload !== "object" || Array.isArray(cmd.payload)) {
    throw new DomainError("VALIDATION_ERROR", "payload must be an object", 400);
  }
  return { payload: cmd.payload as Record<string, unknown> };
}

export function validateRequestApprovalCommand(cmd: RequestApprovalCommand): void {
  assertTenantId(cmd.tenant_id);
  assertNonEmpty(cmd.requested_by, "requested_by");
  assertNonEmpty(cmd.reason, "reason");
  if (!cmd.goal_id && !cmd.task_id) {
    throw new DomainError("VALIDATION_ERROR", "goal_id or task_id is required", 400);
  }
}

export function validateDecideApprovalCommand(cmd: DecideApprovalCommand): void {
  assertTenantId(cmd.tenant_id);
  assertNonEmpty(cmd.approval_request_id, "approval_request_id");
  assertNonEmpty(cmd.decided_by, "decided_by");
  if (cmd.decision !== "approved" && cmd.decision !== "rejected") {
    throw new DomainError("VALIDATION_ERROR", "decision must be approved or rejected", 400);
  }
}
