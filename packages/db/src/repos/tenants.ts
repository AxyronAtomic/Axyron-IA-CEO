import type { DbLike as DbClient } from "./common.ts";
import { jsonParam, nowIso, parseJson, ph } from "./common.ts";

export interface TenantRow {
  id: string;
  name: string;
  status: string;
  owner_user_id: string | null;
  config: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

interface TenantDbRow {
  id: string;
  name: string;
  status: string;
  owner_user_id: string | null;
  config_json: unknown;
  created_at: string;
  updated_at: string;
}

function map(row: TenantDbRow): TenantRow {
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    owner_user_id: row.owner_user_id ?? null,
    config: parseJson<Record<string, unknown>>(row.config_json, {}),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function createTenant(db: DbClient, input: { id: string; name: string; ownerUserId?: string | null; config?: Record<string, unknown> }): Promise<TenantRow> {
  const now = nowIso();
  const sql = `INSERT INTO tenants (id, name, status, owner_user_id, config_json, created_at, updated_at)
    VALUES (${ph(db.kind, 1)}, ${ph(db.kind, 2)}, ${ph(db.kind, 3)}, ${ph(db.kind, 4)}, ${ph(db.kind, 5)}, ${ph(db.kind, 6)}, ${ph(db.kind, 7)})`;
  await db.query(sql, [input.id, input.name, "active", input.ownerUserId ?? null, jsonParam(input.config ?? {}), now, now]);
  const got = await getTenantById(db, input.id);
  if (!got) throw new Error("tenant insert failed");
  return got;
}

export async function getTenantById(db: DbClient, id: string): Promise<TenantRow | null> {
  const res = await db.query<TenantDbRow>(`SELECT * FROM tenants WHERE id = ${ph(db.kind, 1)}`, [id]);
  const row = res.rows[0];
  return row ? map(row) : null;
}
