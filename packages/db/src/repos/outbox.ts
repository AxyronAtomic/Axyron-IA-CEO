import type { DbLike as DbClient } from "./common.ts";
import { jsonParam, nowIso, parseJson, ph } from "./common.ts";

export type OutboxStatus = "pending" | "published" | "failed" | "dead_letter";

export interface OutboxEventRow {
  id: string;
  tenant_id: string;
  event_type: string;
  schema_version: string;
  occurred_at: string;
  producer: string;
  correlation_id: string;
  causation_id: string | null;
  idempotency_key: string;
  subject_type: string;
  subject_id: string;
  payload: Record<string, unknown>;
  status: OutboxStatus;
  available_at: string;
  published_at: string | null;
  attempts: number;
}

interface OutboxEventDbRow {
  id: string;
  tenant_id: string;
  event_type: string;
  schema_version: string;
  occurred_at: string;
  producer: string;
  correlation_id: string;
  causation_id: string | null;
  idempotency_key: string;
  subject_type: string;
  subject_id: string;
  payload_json: unknown;
  status: OutboxStatus;
  available_at: string;
  published_at: string | null;
  attempts: number;
}

function map(row: OutboxEventDbRow): OutboxEventRow {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    event_type: row.event_type,
    schema_version: row.schema_version,
    occurred_at: row.occurred_at,
    producer: row.producer,
    correlation_id: row.correlation_id,
    causation_id: row.causation_id ?? null,
    idempotency_key: row.idempotency_key,
    subject_type: row.subject_type,
    subject_id: row.subject_id,
    payload: parseJson<Record<string, unknown>>(row.payload_json, {}),
    status: row.status,
    available_at: row.available_at,
    published_at: row.published_at ?? null,
    attempts: Number(row.attempts ?? 0),
  };
}

export interface EnqueueOutboxEventInput {
  id: string;
  tenantId: string;
  eventType: string;
  schemaVersion?: string;
  occurredAt?: string;
  producer: string;
  correlationId: string;
  causationId?: string | null;
  idempotencyKey: string;
  subjectType: string;
  subjectId: string;
  payload?: Record<string, unknown>;
  availableAt?: string;
}

export async function enqueueOutboxEvent(db: DbClient, input: EnqueueOutboxEventInput): Promise<OutboxEventRow> {
  const now = nowIso();
  const sql = `INSERT INTO outbox_events (
    id, tenant_id, event_type, schema_version, occurred_at, producer, correlation_id, causation_id,
    idempotency_key, subject_type, subject_id, payload_json, status, available_at, published_at, attempts
  ) VALUES (
    ${ph(db.kind, 1)}, ${ph(db.kind, 2)}, ${ph(db.kind, 3)}, ${ph(db.kind, 4)}, ${ph(db.kind, 5)},
    ${ph(db.kind, 6)}, ${ph(db.kind, 7)}, ${ph(db.kind, 8)}, ${ph(db.kind, 9)}, ${ph(db.kind, 10)},
    ${ph(db.kind, 11)}, ${ph(db.kind, 12)}, ${ph(db.kind, 13)}, ${ph(db.kind, 14)}, ${ph(db.kind, 15)}, ${ph(db.kind, 16)}
  )`;
  await db.query(sql, [
    input.id,
    input.tenantId,
    input.eventType,
    input.schemaVersion ?? "1.0",
    input.occurredAt ?? now,
    input.producer,
    input.correlationId,
    input.causationId ?? null,
    input.idempotencyKey,
    input.subjectType,
    input.subjectId,
    jsonParam(input.payload ?? {}),
    "pending",
    input.availableAt ?? now,
    null,
    0,
  ]);
  const row = await getOutboxEventById(db, input.tenantId, input.id);
  if (!row) throw new Error("outbox event insert failed");
  return row;
}

export async function getOutboxEventById(db: DbClient, tenantId: string, id: string): Promise<OutboxEventRow | null> {
  const res = await db.query<OutboxEventDbRow>(
    `SELECT * FROM outbox_events WHERE tenant_id = ${ph(db.kind, 1)} AND id = ${ph(db.kind, 2)}`,
    [tenantId, id],
  );
  const row = res.rows[0];
  return row ? map(row) : null;
}

export async function listPendingOutboxEvents(db: DbClient, tenantId: string, limit = 100): Promise<OutboxEventRow[]> {
  const res = await db.query<OutboxEventDbRow>(
    `SELECT * FROM outbox_events WHERE tenant_id = ${ph(db.kind, 1)} AND status = ${ph(db.kind, 2)} ORDER BY available_at ASC LIMIT ${ph(db.kind, 3)}`,
    [tenantId, "pending", limit],
  );
  return res.rows.map(map);
}
