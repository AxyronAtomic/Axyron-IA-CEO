import { randomUUID, createHash } from "node:crypto";

export type TenantId = string;
export type GoalId = string;
export type PlanId = string;
export type TaskId = string;
export type UserId = string;
export type ApprovalRequestId = string;

export type ActorType = "human" | "agent" | "system" | "policy";
export type GoalStatus =
  | "draft" | "planned" | "in_progress" | "evaluating" | "pending_approval"
  | "blocked" | "replanning" | "completed" | "failed" | "cancelled" | "rejected";

export type PlanStatus = "draft" | "active" | "superseded" | "failed" | "completed" | "cancelled";

export type TaskStatus =
  | "pending" | "ready" | "pending_approval" | "queued" | "leased" | "running"
  | "succeeded" | "failed" | "blocked" | "dead_letter" | "rejected" | "cancelled" | "verified";

export type ApprovalStatus = "pending" | "approved" | "rejected" | "expired" | "cancelled";

export function newId(prefix: string): string {
  // UUID is globally unique; prefix makes IDs readable. ULID can replace later behind same interface.
  return `${prefix}_${randomUUID().replace(/-/g, "")}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) {
      out[key] = sortValue(obj[key]);
    }
    return out;
  }
  return value;
}

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

export function payloadHash(value: unknown): string {
  return `sha256:${sha256Hex(canonicalJson(value))}`;
}

export class DomainError extends Error {
  public readonly code: string;
  public readonly status: number;
  public readonly details?: unknown;
  constructor(code: string, message: string, status = 400, details?: unknown) {
    super(message);
    this.name = "DomainError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function assertTenantId(tenantId: string | undefined | null): asserts tenantId is string {
  if (!tenantId || typeof tenantId !== "string" || tenantId.trim().length === 0) {
    throw new DomainError("TENANT_REQUIRED", "tenant_id is required", 400);
  }
}

export function assertNonEmpty(value: string | undefined | null, field: string): asserts value is string {
  if (!value || typeof value !== "string" || value.trim().length === 0) {
    throw new DomainError("VALIDATION_ERROR", `${field} is required`, 400);
  }
}

export function requireTenantMatch(resourceTenantId: string, requestTenantId: string, resource: string): void {
  if (resourceTenantId !== requestTenantId) {
    // Do not leak existence of other-tenant resources.
    throw new DomainError("NOT_FOUND", `${resource} not found`, 404);
  }
}

// --- State machines (minimal, explicit) ---

const GOAL_TRANSITIONS: Record<GoalStatus, readonly GoalStatus[]> = {
  draft: ["planned", "cancelled"],
  planned: ["in_progress", "pending_approval", "blocked", "cancelled"],
  in_progress: ["evaluating", "blocked", "pending_approval", "cancelled"],
  evaluating: ["completed", "replanning", "blocked", "failed"],
  pending_approval: ["planned", "rejected", "blocked", "cancelled"],
  blocked: ["replanning", "cancelled", "planned"],
  replanning: ["planned", "failed", "cancelled"],
  completed: [],
  failed: ["replanning", "cancelled"],
  cancelled: [],
  rejected: ["cancelled"],
};

const TASK_TRANSITIONS: Record<TaskStatus, readonly TaskStatus[]> = {
  pending: ["ready", "blocked", "cancelled"],
  ready: ["pending_approval", "queued", "blocked", "cancelled"],
  pending_approval: ["ready", "rejected", "cancelled"],
  queued: ["leased", "failed", "cancelled"],
  leased: ["running", "failed", "queued"],
  running: ["succeeded", "failed", "blocked", "cancelled"],
  succeeded: ["verified", "blocked"],
  failed: ["ready", "dead_letter", "cancelled"],
  blocked: ["ready", "cancelled"],
  dead_letter: [],
  rejected: [],
  cancelled: [],
  verified: [],
};

const PLAN_TRANSITIONS: Record<PlanStatus, readonly PlanStatus[]> = {
  draft: ["active", "cancelled"],
  active: ["superseded", "completed", "failed", "cancelled"],
  superseded: [],
  completed: [],
  failed: [],
  cancelled: [],
};

export function canTransitionGoal(from: GoalStatus, to: GoalStatus): boolean {
  return GOAL_TRANSITIONS[from].includes(to);
}
export function canTransitionTask(from: TaskStatus, to: TaskStatus): boolean {
  return TASK_TRANSITIONS[from].includes(to);
}
export function canTransitionPlan(from: PlanStatus, to: PlanStatus): boolean {
  return PLAN_TRANSITIONS[from].includes(to);
}

export function assertGoalTransition(from: GoalStatus, to: GoalStatus): void {
  if (!canTransitionGoal(from, to)) {
    throw new DomainError("INVALID_STATE_TRANSITION", `Goal transition not allowed: ${from} -> ${to}`, 409);
  }
}
export function assertTaskTransition(from: TaskStatus, to: TaskStatus): void {
  if (!canTransitionTask(from, to)) {
    throw new DomainError("INVALID_STATE_TRANSITION", `Task transition not allowed: ${from} -> ${to}`, 409);
  }
}
export function assertPlanTransition(from: PlanStatus, to: PlanStatus): void {
  if (!canTransitionPlan(from, to)) {
    throw new DomainError("INVALID_STATE_TRANSITION", `Plan transition not allowed: ${from} -> ${to}`, 409);
  }
}

export type RiskLevel = "low" | "medium" | "high";
export type Priority = "low" | "normal" | "high" | "critical";

export interface SuccessCriterion {
  id: string;
  type: "artifact_exists" | "task_status" | "manual_approval" | "http_check" | "metric_threshold" | "manual_attestation";
  description: string;
  required: boolean;
}

export function validateSuccessCriteria(value: unknown): SuccessCriterion[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new DomainError("VALIDATION_ERROR", "success_criteria must be a non-empty array", 400);
  }
  const allowed = new Set(["artifact_exists", "task_status", "manual_approval", "http_check", "metric_threshold", "manual_attestation"]);
  return value.map((item, idx) => {
    if (!item || typeof item !== "object") throw new DomainError("VALIDATION_ERROR", `success_criteria[${idx}] must be object`, 400);
    const c = item as Record<string, unknown>;
    const id = c["id"];
    const type = c["type"];
    const description = c["description"];
    const required = c["required"];
    if (typeof id !== "string" || !id) throw new DomainError("VALIDATION_ERROR", `success_criteria[${idx}].id required`, 400);
    if (typeof type !== "string" || !allowed.has(type)) throw new DomainError("VALIDATION_ERROR", `success_criteria[${idx}].type invalid`, 400);
    if (typeof description !== "string" || !description) throw new DomainError("VALIDATION_ERROR", `success_criteria[${idx}].description required`, 400);
    if (typeof required !== "boolean") throw new DomainError("VALIDATION_ERROR", `success_criteria[${idx}].required boolean required`, 400);
    return { id, type: type as SuccessCriterion["type"], description, required };
  });
}
