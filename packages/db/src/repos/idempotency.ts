import type { DbLike as DbClient } from "./common.ts";
import { jsonParam, nowIso, parseJson, ph } from "./common.ts";

export interface IdempotencyKeyRow {
  id: string;
  tenant_id: string;
  actor_id: string;
  route: string;
  idempotency_key: string;
  request_hash: string;
  status_code: number;
  response_json: unknown;
  resource_type: string | null;
  resource_id: string | null;
  created_at: string;
}

interface IdempotencyDbRow {
  id: string;
  tenant_id: string;
  actor_id: string;
  route: string;
  idempotency_key: string;
  request_hash: string;
  status_code: number;
  response_json: unknown;
  resource_type: string | null;
  resource_id: string | null;
  created_at: string;
}

function map(row: IdempotencyDbRow): IdempotencyKeyRow {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    actor_id: row.actor_id,
    route: row.route,
    idempotency_key: row.idempotency_key,
    request_hash: row.request_hash,
    status_code: Number(row.status_code),
    response_json: parseJson<unknown>(row.response_json, null),
    resource_type: row.resource_type ?? null,
    resource_id: row.resource_id ?? null,
    created_at: row.created_at,
  };
}

export async function getIdempotencyKey(
  db: DbClient,
  tenantId: string,
  actorId: string,
  route: string,
  key: string,
): Promise<IdempotencyKeyRow | null> {
  const res = await db.query<IdempotencyDbRow>(
    `SELECT * FROM idempotency_keys WHERE tenant_id = ${ph(db.kind, 1)} AND actor_id = ${ph(db.kind, 2)} AND route = ${ph(db.kind, 3)} AND idempotency_key = ${ph(db.kind, 4)}`,
    [tenantId, actorId, route, key],
  );
  return res.rows[0] ? map(res.rows[0]) : null;
}

export interface InsertIdempotencyKeyInput {
  id: string;
  tenantId: string;
  actorId: string;
  route: string;
  idempotencyKey: string;
  requestHash: string;
  statusCode: number;
  responseJson: unknown;
  resourceType?: string | null;
  resourceId?: string | null;
}

export async function insertIdempotencyKey(db: DbClient, input: InsertIdempotencyKeyInput): Promise<void> {
  await db.query(
    `INSERT INTO idempotency_keys (
      id, tenant_id, actor_id, route, idempotency_key, request_hash, status_code, response_json, resource_type, resource_id, created_at
    ) VALUES (
      ${ph(db.kind, 1)}, ${ph(db.kind, 2)}, ${ph(db.kind, 3)}, ${ph(db.kind, 4)}, ${ph(db.kind, 5)},
      ${ph(db.kind, 6)}, ${ph(db.kind, 7)}, ${ph(db.kind, 8)}, ${ph(db.kind, 9)}, ${ph(db.kind, 10)}, ${ph(db.kind, 11)}
    )`,
    [
      input.id,
      input.tenantId,
      input.actorId,
      input.route,
      input.idempotencyKey,
      input.requestHash,
      input.statusCode,
      jsonParam(input.responseJson),
      input.resourceType ?? null,
      input.resourceId ?? null,
      nowIso(),
    ],
  );
}
