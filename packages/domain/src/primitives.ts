import { randomUUID, createHash } from "node:crypto";

export type TenantId = string;
export type GoalId = string;
export type PlanId = string;
export type TaskId = string;
export type UserId = string;
export type ApprovalRequestId = string;
export type EvidenceId = string;

export type ActorType = "human" | "agent" | "system" | "policy";
export type GoalStatus =
  | "draft" | "planned" | "in_progress" | "evaluating" | "pending_approval"
  | "blocked" | "replanning" | "completed" | "failed" | "cancelled" | "rejected";

export type PlanStatus = "draft" | "active" | "superseded" | "failed" | "completed" | "cancelled";

export type TaskStatus =
  | "pending" | "ready" | "pending_approval" | "queued" | "leased" | "running"
  | "succeeded" | "failed" | "blocked" | "dead_letter" | "rejected" | "cancelled" | "verified";

export type ApprovalStatus = "pending" | "approved" | "rejected" | "expired" | "cancelled";

export type RiskLevel = "low" | "medium" | "high";
export type Priority = "low" | "normal" | "high" | "critical";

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
