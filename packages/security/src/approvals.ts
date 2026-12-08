import {
  assertNonEmpty,
  assertTenantId,
  canonicalJson,
  DomainError,
  newId,
  nowIso,
  payloadHash,
  requireTenantMatch,
  type ApprovalStatus,
} from "@axyron/domain";
import type { RiskLevel } from "@axyron/domain";

export type ApprovalSubjectType = "goal" | "plan" | "task" | "tool_call" | "action" | (string & {});
export type ApprovalDecisionKind = "approve" | "reject";

export interface ApprovalRequestRecord {
  id: string;
  tenantId: string;
  subjectType: ApprovalSubjectType;
  subjectId: string;
  actionType: string;
  payloadHash: string;
  payload: unknown;
  riskLevel: RiskLevel;
  requestedBy: string;
  status: ApprovalStatus;
  expiresAt: string | null;
  createdAt: string;
  reason?: string | null;
}

export interface ApprovalDecisionRecord {
  id: string;
  tenantId: string;
  approvalRequestId: string;
  actorId: string;
  decision: ApprovalDecisionKind;
  reason: string;
  payloadHash: string;
  createdAt: string;
}

/** Persistence port. Implementations (DB, in-memory) must enforce tenant scoping. */
export interface ApprovalStore {
  getRequest(tenantId: string, requestId: string): Promise<ApprovalRequestRecord | null>;
  saveRequest(request: ApprovalRequestRecord): Promise<void>;
  /** Atomically persist the decision and the updated request status. */
  saveDecisionAndUpdateRequest(
    decision: ApprovalDecisionRecord,
    request: ApprovalRequestRecord,
  ): Promise<void>;
}

export interface CreateApprovalRequestInput {
  tenantId: string;
  subjectType: ApprovalSubjectType;
  subjectId: string;
  actionType: string;
  payload: unknown;
  riskLevel: RiskLevel;
  requestedBy: string;
  expiresAt?: string | null;
  requestId?: string;
  createdAt?: string;
  reason?: string | null;
}

export interface DecideApprovalInput {
  tenantId: string;
  requestId: string;
  actorId: string;
  decision: ApprovalDecisionKind;
  reason?: string;
  /** Must match the stored request payload hash (binding). */
  payloadHash: string;
  decisionId?: string;
  decidedAt?: string;
}

export interface ApprovalDecisionResult {
  request: ApprovalRequestRecord;
  decision: ApprovalDecisionRecord;
}

function assertIsoDate(value: string, field: string): string {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) {
    throw new DomainError("VALIDATION_ERROR", `${field} must be a valid ISO date`, 400);
  }
  return d.toISOString();
}

function normalizeExpiresAt(expiresAt: string | null | undefined): string | null {
  if (expiresAt === undefined || expiresAt === null || expiresAt === "") return null;
  return assertIsoDate(expiresAt, "expiresAt");
}

export function computeApprovalPayloadHash(payload: unknown): string {
  return payloadHash(payload);
}

export function canonicalizeApprovalPayload(payload: unknown): string {
  return canonicalJson(payload);
}

export function isApprovalExpired(request: Pick<ApprovalRequestRecord, "expiresAt" | "status">, at = nowIso()): boolean {
  if (request.status === "expired") return true;
  if (!request.expiresAt) return false;
  const exp = new Date(request.expiresAt).getTime();
  const now = new Date(assertIsoDate(at, "at")).getTime();
  return now >= exp;
}

export function assertApprovalTenantScope(
  requestTenantId: string,
  expectedTenantId: string,
  resource = "approval_request",
): void {
  assertTenantId(expectedTenantId);
  assertTenantId(requestTenantId);
  requireTenantMatch(requestTenantId, expectedTenantId, resource);
}

export function assertApprovalPayloadBinding(
  request: Pick<ApprovalRequestRecord, "payloadHash" | "id">,
  providedPayloadHash: string,
): void {
  assertNonEmpty(providedPayloadHash, "payloadHash");
  if (request.payloadHash !== providedPayloadHash) {
    throw new DomainError(
      "APPROVAL_PAYLOAD_MISMATCH",
      `Approval payload hash does not match request ${request.id}`,
      409,
      { requestId: request.id },
    );
  }
}

export function assertApprovalPending(
  request: Pick<ApprovalRequestRecord, "status" | "id" | "expiresAt">,
  at = nowIso(),
): void {
  if (request.status === "pending") {
    if (isApprovalExpired(request, at)) {
      throw new DomainError("APPROVAL_EXPIRED", `Approval request ${request.id} is expired`, 409, {
        requestId: request.id,
      });
    }
    return;
  }
  if (request.status === "expired") {
    throw new DomainError("APPROVAL_EXPIRED", `Approval request ${request.id} is expired`, 409, {
      requestId: request.id,
    });
  }
  if (request.status === "approved" || request.status === "rejected" || request.status === "cancelled") {
    throw new DomainError(
      "APPROVAL_NOT_PENDING",
      `Approval request ${request.id} is not pending (status=${request.status})`,
      409,
      { requestId: request.id, status: request.status },
    );
  }
  throw new DomainError("APPROVAL_NOT_PENDING", `Approval request ${request.id} is not pending`, 409, {
    requestId: request.id,
    status: request.status,
  });
}

export function buildApprovalRequest(input: CreateApprovalRequestInput): ApprovalRequestRecord {
  assertTenantId(input.tenantId);
  assertNonEmpty(input.subjectType, "subjectType");
  assertNonEmpty(input.subjectId, "subjectId");
  assertNonEmpty(input.actionType, "actionType");
  assertNonEmpty(input.requestedBy, "requestedBy");
  if (!["low", "medium", "high"].includes(input.riskLevel)) {
    throw new DomainError("VALIDATION_ERROR", "riskLevel must be low|medium|high", 400);
  }

  const createdAt = input.createdAt ? assertIsoDate(input.createdAt, "createdAt") : nowIso();
  const expiresAt = normalizeExpiresAt(input.expiresAt);
  if (expiresAt && new Date(expiresAt).getTime() <= new Date(createdAt).getTime()) {
    throw new DomainError("VALIDATION_ERROR", "expiresAt must be after createdAt", 400);
  }

  return {
    id: input.requestId?.trim() || newId("apr"),
    tenantId: input.tenantId.trim(),
    subjectType: input.subjectType.trim(),
    subjectId: input.subjectId.trim(),
    actionType: input.actionType.trim(),
    payloadHash: computeApprovalPayloadHash(input.payload),
    payload: input.payload,
    riskLevel: input.riskLevel,
    requestedBy: input.requestedBy.trim(),
    status: "pending",
    expiresAt,
    createdAt,
    reason: input.reason ?? null,
  };
}

export async function createApprovalRequest(
  store: ApprovalStore,
  input: CreateApprovalRequestInput,
): Promise<ApprovalRequestRecord> {
  const request = buildApprovalRequest(input);
  // Defense in depth: ensure computed hash is the canonical one for the same payload.
  const recomputed = computeApprovalPayloadHash(request.payload);
  if (recomputed !== request.payloadHash) {
    throw new DomainError("APPROVAL_PAYLOAD_MISMATCH", "Approval payload hash binding failed", 500);
  }
  await store.saveRequest(request);
  return request;
}

function assertDecisionKind(decision: string): asserts decision is ApprovalDecisionKind {
  if (decision !== "approve" && decision !== "reject") {
    throw new DomainError("VALIDATION_ERROR", "decision must be approve or reject", 400);
  }
}

async function decideApprovalRequest(
  store: ApprovalStore,
  input: DecideApprovalInput,
): Promise<ApprovalDecisionResult> {
  assertTenantId(input.tenantId);
  assertNonEmpty(input.requestId, "requestId");
  assertNonEmpty(input.actorId, "actorId");
  assertDecisionKind(input.decision);
  const decidedAt = input.decidedAt ? assertIsoDate(input.decidedAt, "decidedAt") : nowIso();

  const existing = await store.getRequest(input.tenantId.trim(), input.requestId.trim());
  if (!existing) {
    throw new DomainError("NOT_FOUND", "approval_request not found", 404);
  }

  assertApprovalTenantScope(existing.tenantId, input.tenantId.trim(), "approval_request");
  // Scope validation: the request must belong to the same tenant and be the targeted request.
  if (existing.id !== input.requestId.trim()) {
    throw new DomainError("NOT_FOUND", "approval_request not found", 404);
  }

  assertApprovalPending(existing, decidedAt);
  assertApprovalPayloadBinding(existing, input.payloadHash);

  const decision: ApprovalDecisionRecord = {
    id: input.decisionId?.trim() || newId("apd"),
    tenantId: existing.tenantId,
    approvalRequestId: existing.id,
    actorId: input.actorId.trim(),
    decision: input.decision,
    reason: (input.reason ?? "").trim(),
    payloadHash: input.payloadHash,
    createdAt: decidedAt,
  };

  const updated: ApprovalRequestRecord = {
    ...existing,
    status: input.decision === "approve" ? "approved" : "rejected",
  };

  await store.saveDecisionAndUpdateRequest(decision, updated);
  return { request: updated, decision };
}

export async function approveApprovalRequest(
  store: ApprovalStore,
  input: Omit<DecideApprovalInput, "decision">,
): Promise<ApprovalDecisionResult> {
  return decideApprovalRequest(store, { ...input, decision: "approve" });
}

export async function rejectApprovalRequest(
  store: ApprovalStore,
  input: Omit<DecideApprovalInput, "decision">,
): Promise<ApprovalDecisionResult> {
  return decideApprovalRequest(store, { ...input, decision: "reject" });
}

/**
 * Marks a pending request as expired when its expiresAt has passed.
 * Returns the updated record when an expiration transition happened, otherwise null.
 * Does not mutate already-decided requests.
 */
export async function expireApprovalRequest(
  store: ApprovalStore,
  input: { tenantId: string; requestId: string; at?: string; decisionId?: string; actorId?: string },
): Promise<ApprovalRequestRecord | null> {
  assertTenantId(input.tenantId);
  assertNonEmpty(input.requestId, "requestId");
  const at = input.at ? assertIsoDate(input.at, "at") : nowIso();

  const existing = await store.getRequest(input.tenantId.trim(), input.requestId.trim());
  if (!existing) {
    throw new DomainError("NOT_FOUND", "approval_request not found", 404);
  }
  assertApprovalTenantScope(existing.tenantId, input.tenantId.trim(), "approval_request");

  if (existing.status !== "pending") return null;
  if (!isApprovalExpired(existing, at)) return null;

  const expired: ApprovalRequestRecord = { ...existing, status: "expired" };
  const decision: ApprovalDecisionRecord = {
    id: input.decisionId?.trim() || newId("apd"),
    tenantId: existing.tenantId,
    approvalRequestId: existing.id,
    actorId: (input.actorId ?? "system").trim() || "system",
    decision: "reject",
    reason: "expired",
    payloadHash: existing.payloadHash,
    createdAt: at,
  };
  await store.saveDecisionAndUpdateRequest(decision, expired);
  return expired;
}

export interface ApprovalScopeExpectation {
  tenantId: string;
  subjectType?: string;
  subjectId?: string;
  actionType?: string;
  payloadHash?: string;
}

export function assertApprovalRequestScope(
  request: ApprovalRequestRecord,
  expected: ApprovalScopeExpectation,
): void {
  assertApprovalTenantScope(request.tenantId, expected.tenantId, "approval_request");
  if (expected.subjectType && request.subjectType !== expected.subjectType) {
    throw new DomainError("APPROVAL_SCOPE_MISMATCH", "Approval request subjectType mismatch", 409, {
      requestId: request.id,
    });
  }
  if (expected.subjectId && request.subjectId !== expected.subjectId) {
    throw new DomainError("APPROVAL_SCOPE_MISMATCH", "Approval request subjectId mismatch", 409, {
      requestId: request.id,
    });
  }
  if (expected.actionType && request.actionType !== expected.actionType) {
    throw new DomainError("APPROVAL_SCOPE_MISMATCH", "Approval request actionType mismatch", 409, {
      requestId: request.id,
    });
  }
  if (expected.payloadHash) {
    assertApprovalPayloadBinding(request, expected.payloadHash);
  }
}
