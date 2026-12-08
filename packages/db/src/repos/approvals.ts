import type { DbLike as DbClient } from "./common.ts";
import type { TransactionalDb } from "../types.ts";
import { jsonParam, nowIso, parseJson, ph } from "./common.ts";

/**
 * DB repo for approval_requests / approval_decisions (C02 Fase 1b).
 *
 * Tenant scoping is mandatory on every read/write.
 * approval_decisions is append-only in schema (triggers); this repo never updates/deletes it.
 *
 * Mapping note (security ApprovalStore port -> DB):
 * - ApprovalStore.getRequest(tenantId, requestId) -> getApprovalRequestById(db, tenantId, requestId)
 * - ApprovalStore.saveRequest(request) -> insertApprovalRequest(db, { ...request fields mapped ... })
 * - ApprovalStore.saveDecisionAndUpdateRequest(decision, request) -> saveApprovalDecisionAndUpdateRequest(db, ...)
 *   (atomic when db supports transaction(); otherwise sequential on same client/tx)
 */

export type ApprovalRequestStatus = "pending" | "approved" | "rejected" | "expired" | "cancelled";
export type ApprovalRiskLevel = "low" | "medium" | "high";
export type ApprovalDecisionKind = "approve" | "reject";

export interface ApprovalRequestRow {
  id: string;
  tenant_id: string;
  subject_type: string;
  subject_id: string;
  action_type: string;
  payload_hash: string;
  payload: unknown;
  risk_level: ApprovalRiskLevel;
  requested_by: string;
  status: ApprovalRequestStatus;
  expires_at: string | null;
  created_at: string;
}

interface ApprovalRequestDbRow {
  id: string;
  tenant_id: string;
  subject_type: string;
  subject_id: string;
  action_type: string;
  payload_hash: string;
  payload_json: unknown;
  risk_level: ApprovalRiskLevel;
  requested_by: string;
  status: ApprovalRequestStatus;
  expires_at: string | null;
  created_at: string;
}

function mapRequest(row: ApprovalRequestDbRow): ApprovalRequestRow {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    subject_type: row.subject_type,
    subject_id: row.subject_id,
    action_type: row.action_type,
    payload_hash: row.payload_hash,
    payload: parseJson<unknown>(row.payload_json, null),
    risk_level: row.risk_level,
    requested_by: row.requested_by,
    status: row.status,
    expires_at: row.expires_at ?? null,
    created_at: row.created_at,
  };
}

export interface InsertApprovalRequestInput {
  id: string;
  tenantId: string;
  subjectType: string;
  subjectId: string;
  actionType: string;
  payloadHash: string;
  payload: unknown;
  riskLevel: ApprovalRiskLevel;
  requestedBy: string;
  status?: ApprovalRequestStatus;
  expiresAt?: string | null;
  createdAt?: string;
}

export async function insertApprovalRequest(db: DbClient, input: InsertApprovalRequestInput): Promise<ApprovalRequestRow> {
  const createdAt = input.createdAt ?? nowIso();
  await db.query(
    `INSERT INTO approval_requests (
      id, tenant_id, subject_type, subject_id, action_type, payload_hash, payload_json,
      risk_level, requested_by, status, expires_at, created_at
    ) VALUES (
      ${ph(db.kind, 1)}, ${ph(db.kind, 2)}, ${ph(db.kind, 3)}, ${ph(db.kind, 4)}, ${ph(db.kind, 5)},
      ${ph(db.kind, 6)}, ${ph(db.kind, 7)}, ${ph(db.kind, 8)}, ${ph(db.kind, 9)}, ${ph(db.kind, 10)},
      ${ph(db.kind, 11)}, ${ph(db.kind, 12)}
    )`,
    [
      input.id,
      input.tenantId,
      input.subjectType,
      input.subjectId,
      input.actionType,
      input.payloadHash,
      jsonParam(input.payload),
      input.riskLevel,
      input.requestedBy,
      input.status ?? "pending",
      input.expiresAt ?? null,
      createdAt,
    ],
  );
  const row = await getApprovalRequestById(db, input.tenantId, input.id);
  if (!row) throw new Error("approval request insert failed");
  return row;
}

export async function getApprovalRequestById(db: DbClient, tenantId: string, id: string): Promise<ApprovalRequestRow | null> {
  const res = await db.query<ApprovalRequestDbRow>(
    `SELECT * FROM approval_requests WHERE tenant_id = ${ph(db.kind, 1)} AND id = ${ph(db.kind, 2)}`,
    [tenantId, id],
  );
  return res.rows[0] ? mapRequest(res.rows[0]) : null;
}

export interface ListApprovalRequestsInput {
  tenantId: string;
  status?: ApprovalRequestStatus;
  limit?: number;
}

export async function listApprovalRequests(db: DbClient, input: ListApprovalRequestsInput): Promise<ApprovalRequestRow[]> {
  const limit = Math.max(1, Math.min(input.limit ?? 100, 500));
  if (input.status) {
    const res = await db.query<ApprovalRequestDbRow>(
      `SELECT * FROM approval_requests
       WHERE tenant_id = ${ph(db.kind, 1)} AND status = ${ph(db.kind, 2)}
       ORDER BY created_at DESC LIMIT ${ph(db.kind, 3)}`,
      [input.tenantId, input.status, limit],
    );
    return res.rows.map(mapRequest);
  }
  const res = await db.query<ApprovalRequestDbRow>(
    `SELECT * FROM approval_requests WHERE tenant_id = ${ph(db.kind, 1)} ORDER BY created_at DESC LIMIT ${ph(db.kind, 2)}`,
    [input.tenantId, limit],
  );
  return res.rows.map(mapRequest);
}

export async function updateApprovalRequestStatus(
  db: DbClient,
  input: { tenantId: string; id: string; status: ApprovalRequestStatus },
): Promise<ApprovalRequestRow | null> {
  await db.query(
    `UPDATE approval_requests SET status = ${ph(db.kind, 1)}
     WHERE tenant_id = ${ph(db.kind, 2)} AND id = ${ph(db.kind, 3)}`,
    [input.status, input.tenantId, input.id],
  );
  return getApprovalRequestById(db, input.tenantId, input.id);
}

export interface ApprovalDecisionRow {
  id: string;
  tenant_id: string;
  approval_request_id: string;
  actor_id: string;
  decision: ApprovalDecisionKind;
  reason: string;
  payload_hash: string;
  created_at: string;
}

interface ApprovalDecisionDbRow {
  id: string;
  tenant_id: string;
  approval_request_id: string;
  actor_id: string;
  decision: ApprovalDecisionKind;
  reason: string;
  payload_hash: string;
  created_at: string;
}

function mapDecision(row: ApprovalDecisionDbRow): ApprovalDecisionRow {
  return { ...row };
}

export interface InsertApprovalDecisionInput {
  id: string;
  tenantId: string;
  approvalRequestId: string;
  actorId: string;
  decision: ApprovalDecisionKind;
  reason?: string;
  payloadHash: string;
  createdAt?: string;
}

export async function insertApprovalDecision(db: DbClient, input: InsertApprovalDecisionInput): Promise<ApprovalDecisionRow> {
  const createdAt = input.createdAt ?? nowIso();
  await db.query(
    `INSERT INTO approval_decisions (
      id, tenant_id, approval_request_id, actor_id, decision, reason, payload_hash, created_at
    ) VALUES (
      ${ph(db.kind, 1)}, ${ph(db.kind, 2)}, ${ph(db.kind, 3)}, ${ph(db.kind, 4)}, ${ph(db.kind, 5)},
      ${ph(db.kind, 6)}, ${ph(db.kind, 7)}, ${ph(db.kind, 8)}
    )`,
    [
      input.id,
      input.tenantId,
      input.approvalRequestId,
      input.actorId,
      input.decision,
      input.reason ?? "",
      input.payloadHash,
      createdAt,
    ],
  );
  const row = await getApprovalDecisionById(db, input.tenantId, input.id);
  if (!row) throw new Error("approval decision insert failed");
  return row;
}

export async function getApprovalDecisionById(db: DbClient, tenantId: string, id: string): Promise<ApprovalDecisionRow | null> {
  const res = await db.query<ApprovalDecisionDbRow>(
    `SELECT * FROM approval_decisions WHERE tenant_id = ${ph(db.kind, 1)} AND id = ${ph(db.kind, 2)}`,
    [tenantId, id],
  );
  return res.rows[0] ? mapDecision(res.rows[0]) : null;
}

export async function listApprovalDecisionsByRequest(
  db: DbClient,
  input: { tenantId: string; approvalRequestId: string },
): Promise<ApprovalDecisionRow[]> {
  const res = await db.query<ApprovalDecisionDbRow>(
    `SELECT * FROM approval_decisions
     WHERE tenant_id = ${ph(db.kind, 1)} AND approval_request_id = ${ph(db.kind, 2)}
     ORDER BY created_at ASC`,
    [input.tenantId, input.approvalRequestId],
  );
  return res.rows.map(mapDecision);
}

export interface SaveApprovalDecisionAndUpdateRequestInput {
  tenantId: string;
  requestId: string;
  nextStatus: ApprovalRequestStatus;
  decision: InsertApprovalDecisionInput;
}

/**
 * Atomically (when supported) persists an append-only decision and updates the request status.
 * Enforces tenant scope by scoping both statements with tenant_id.
 */
export async function saveApprovalDecisionAndUpdateRequest(
  db: DbClient | (DbClient & Partial<TransactionalDb>),
  input: SaveApprovalDecisionAndUpdateRequestInput,
): Promise<{ request: ApprovalRequestRow; decision: ApprovalDecisionRow }> {
  const run = async (client: DbClient): Promise<{ request: ApprovalRequestRow; decision: ApprovalDecisionRow }> => {
    // Ensure the target request exists in tenant before writing an append-only decision.
    const existing = await getApprovalRequestById(client, input.tenantId, input.requestId);
    if (!existing) throw new Error("approval request not found");
    if (existing.tenant_id !== input.tenantId) throw new Error("tenant mismatch");

    const decision = await insertApprovalDecision(client, {
      ...input.decision,
      tenantId: input.tenantId,
      approvalRequestId: input.requestId,
    });
    const request = await updateApprovalRequestStatus(client, {
      tenantId: input.tenantId,
      id: input.requestId,
      status: input.nextStatus,
    });
    if (!request) throw new Error("approval request update failed");
    return { request, decision };
  };

  const txDb = db as DbClient & Partial<TransactionalDb>;
  if (typeof txDb.transaction === "function") {
    return txDb.transaction(async (tx) => run(tx));
  }
  return run(db);
}
