import type { DbLike as DbClient } from "./common.ts";
import { canonicalJson, sha256Hex } from "@axyron/domain";
import { jsonParam, nowIso, parseJson, ph } from "./common.ts";

export type AuditAuthorization = "allow" | "deny" | "require_approval" | "not_applicable";
export type AuditOutcome = "success" | "failure" | "blocked" | "pending";

export interface AuditEventRow {
  id: string;
  tenant_id: string | null;
  occurred_at: string;
  actor_type: string;
  actor_id: string;
  action: string;
  target_type: string;
  target_id: string;
  authorization: AuditAuthorization;
  outcome: AuditOutcome;
  correlation_id: string;
  causation_id: string | null;
  request_id: string | null;
  evidence_ref: string | null;
  payload: Record<string, unknown>;
  prev_hash: string | null;
  event_hash: string | null;
}

interface AuditEventDbRow {
  id: string;
  tenant_id: string | null;
  occurred_at: string;
  actor_type: string;
  actor_id: string;
  action: string;
  target_type: string;
  target_id: string;
  authorization: AuditAuthorization;
  outcome: AuditOutcome;
  correlation_id: string;
  causation_id: string | null;
  request_id: string | null;
  evidence_ref: string | null;
  payload_json: unknown;
  prev_hash: string | null;
  event_hash: string | null;
}

function map(row: AuditEventDbRow): AuditEventRow {
  return {
    id: row.id,
    tenant_id: row.tenant_id ?? null,
    occurred_at: row.occurred_at,
    actor_type: row.actor_type,
    actor_id: row.actor_id,
    action: row.action,
    target_type: row.target_type,
    target_id: row.target_id,
    authorization: row.authorization,
    outcome: row.outcome,
    correlation_id: row.correlation_id,
    causation_id: row.causation_id ?? null,
    request_id: row.request_id ?? null,
    evidence_ref: row.evidence_ref ?? null,
    payload: parseJson<Record<string, unknown>>(row.payload_json, {}),
    prev_hash: row.prev_hash ?? null,
    event_hash: row.event_hash ?? null,
  };
}

export interface InsertAuditEventInput {
  id: string;
  tenantId?: string | null;
  occurredAt?: string;
  actorType: string;
  actorId: string;
  action: string;
  targetType: string;
  targetId: string;
  authorization: AuditAuthorization;
  outcome: AuditOutcome;
  correlationId: string;
  causationId?: string | null;
  requestId?: string | null;
  evidenceRef?: string | null;
  payload?: Record<string, unknown>;
  prevHash?: string | null;
  eventHash?: string | null;
}

export async function insertAuditEvent(db: DbClient, input: InsertAuditEventInput): Promise<AuditEventRow> {
  const occurredAt = input.occurredAt ?? nowIso();
  // Tamper-evident chain: link to the previous event of the tenant unless the
  // caller provides the hashes explicitly (e.g. computed under a DB lock).
  let prevHash = input.prevHash;
  if (prevHash === undefined) {
    if (input.tenantId) {
      const prev = await db.query<{ event_hash: string | null }>(
        `SELECT event_hash FROM audit_events WHERE tenant_id = ${ph(db.kind, 1)} ORDER BY occurred_at DESC, id DESC LIMIT 1`,
        [input.tenantId],
      );
      prevHash = prev.rows[0]?.event_hash ?? null;
    } else {
      prevHash = null;
    }
  }
  const payload = input.payload ?? {};
  const eventHash = input.eventHash !== undefined
    ? input.eventHash
    : sha256Hex(canonicalJson({
        id: input.id,
        tenant_id: input.tenantId ?? null,
        occurred_at: occurredAt,
        actor_type: input.actorType,
        actor_id: input.actorId,
        action: input.action,
        target_type: input.targetType,
        target_id: input.targetId,
        authorization: input.authorization,
        outcome: input.outcome,
        correlation_id: input.correlationId,
        causation_id: input.causationId ?? null,
        request_id: input.requestId ?? null,
        evidence_ref: input.evidenceRef ?? null,
        payload,
        prev_hash: prevHash,
      }));
  const sql = `INSERT INTO audit_events (
    id, tenant_id, occurred_at, actor_type, actor_id, action, target_type, target_id,
    "authorization", outcome, correlation_id, causation_id, request_id, evidence_ref, payload_json, prev_hash, event_hash
  ) VALUES (
    ${ph(db.kind, 1)}, ${ph(db.kind, 2)}, ${ph(db.kind, 3)}, ${ph(db.kind, 4)}, ${ph(db.kind, 5)},
    ${ph(db.kind, 6)}, ${ph(db.kind, 7)}, ${ph(db.kind, 8)}, ${ph(db.kind, 9)}, ${ph(db.kind, 10)},
    ${ph(db.kind, 11)}, ${ph(db.kind, 12)}, ${ph(db.kind, 13)}, ${ph(db.kind, 14)}, ${ph(db.kind, 15)},
    ${ph(db.kind, 16)}, ${ph(db.kind, 17)}
  )`;
  await db.query(sql, [
    input.id,
    input.tenantId ?? null,
    occurredAt,
    input.actorType,
    input.actorId,
    input.action,
    input.targetType,
    input.targetId,
    input.authorization,
    input.outcome,
    input.correlationId,
    input.causationId ?? null,
    input.requestId ?? null,
    input.evidenceRef ?? null,
    jsonParam(payload),
    prevHash,
    eventHash,
  ]);
  const row = await getAuditEventById(db, input.id);
  if (!row) throw new Error("audit event insert failed");
  return row;
}

export async function getAuditEventById(db: DbClient, id: string): Promise<AuditEventRow | null> {
  const res = await db.query<AuditEventDbRow>(
    `SELECT * FROM audit_events WHERE id = ${ph(db.kind, 1)}`,
    [id],
  );
  const row = res.rows[0];
  return row ? map(row) : null;
}

export async function listAuditEventsByTenant(db: DbClient, tenantId: string): Promise<AuditEventRow[]> {
  const res = await db.query<AuditEventDbRow>(
    `SELECT * FROM audit_events WHERE tenant_id = ${ph(db.kind, 1)} ORDER BY occurred_at DESC`,
    [tenantId],
  );
  return res.rows.map(map);
}
