/**
 * Worker registry and heartbeat (Carrera 03, fase 3b).
 * Rows are mutable operational state (not append-only): a worker registers,
 * renews its heartbeat and a reaper marks it stale when it stops.
 */
import type { DbLike as DbClient } from "./common.ts";
import { jsonParam, nowIso, parseJson, ph } from "./common.ts";

export type WorkerRegistryStatus = "starting" | "healthy" | "draining" | "stopped" | "stale";

export interface WorkerRegistryRow {
  id: string;
  tenant_id: string;
  worker_id: string;
  status: WorkerRegistryStatus;
  last_heartbeat_at: string;
  capabilities: unknown[];
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

interface WorkerRegistryDbRow {
  id: string;
  tenant_id: string;
  worker_id: string;
  status: WorkerRegistryStatus;
  last_heartbeat_at: string;
  capabilities_json: unknown;
  metadata_json: unknown;
  created_at: string;
  updated_at: string;
}

function map(row: WorkerRegistryDbRow): WorkerRegistryRow {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    worker_id: row.worker_id,
    status: row.status,
    last_heartbeat_at: row.last_heartbeat_at,
    capabilities: parseJson<unknown[]>(row.capabilities_json, []),
    metadata: parseJson<Record<string, unknown>>(row.metadata_json, {}),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function registerWorker(
  db: DbClient,
  input: {
    id: string;
    tenantId: string;
    workerId: string;
    capabilities?: unknown[];
    metadata?: Record<string, unknown>;
    now?: string;
  },
): Promise<WorkerRegistryRow> {
  const now = input.now ?? nowIso();
  await db.query(
    `INSERT INTO worker_registry (id, tenant_id, worker_id, status, last_heartbeat_at, capabilities_json, metadata_json, created_at, updated_at)
     VALUES (${ph(db.kind, 1)}, ${ph(db.kind, 2)}, ${ph(db.kind, 3)}, 'healthy', ${ph(db.kind, 4)}, ${ph(db.kind, 5)}, ${ph(db.kind, 6)}, ${ph(db.kind, 7)}, ${ph(db.kind, 8)})
     ON CONFLICT (tenant_id, worker_id) DO UPDATE SET
       status = 'healthy', last_heartbeat_at = excluded.last_heartbeat_at,
       capabilities_json = excluded.capabilities_json, metadata_json = excluded.metadata_json,
       updated_at = excluded.updated_at`,
    [
      input.id,
      input.tenantId,
      input.workerId,
      now,
      jsonParam(input.capabilities ?? []),
      jsonParam(input.metadata ?? {}),
      now,
      now,
    ],
  );
  const row = await getWorker(db, input.tenantId, input.workerId);
  if (!row) throw new Error("worker registry upsert failed");
  return row;
}

export async function getWorker(db: DbClient, tenantId: string, workerId: string): Promise<WorkerRegistryRow | null> {
  const res = await db.query<WorkerRegistryDbRow>(
    `SELECT * FROM worker_registry WHERE tenant_id = ${ph(db.kind, 1)} AND worker_id = ${ph(db.kind, 2)}`,
    [tenantId, workerId],
  );
  const row = res.rows[0];
  return row ? map(row) : null;
}

export async function listWorkers(db: DbClient, tenantId: string, status?: WorkerRegistryStatus): Promise<WorkerRegistryRow[]> {
  const res = status
    ? await db.query<WorkerRegistryDbRow>(
        `SELECT * FROM worker_registry WHERE tenant_id = ${ph(db.kind, 1)} AND status = ${ph(db.kind, 2)} ORDER BY worker_id`,
        [tenantId, status],
      )
    : await db.query<WorkerRegistryDbRow>(
        `SELECT * FROM worker_registry WHERE tenant_id = ${ph(db.kind, 1)} ORDER BY worker_id`,
        [tenantId],
      );
  return res.rows.map(map);
}

/** Renews the heartbeat; returns false when the worker is not registered in the tenant. */
export async function heartbeatWorker(
  db: DbClient,
  input: { tenantId: string; workerId: string; now?: string },
): Promise<boolean> {
  const now = input.now ?? nowIso();
  const res = await db.query(
    `UPDATE worker_registry SET last_heartbeat_at = ${ph(db.kind, 1)}, status = 'healthy', updated_at = ${ph(db.kind, 2)}
     WHERE tenant_id = ${ph(db.kind, 3)} AND worker_id = ${ph(db.kind, 4)}`,
    [now, now, input.tenantId, input.workerId],
  );
  return (res.rowCount ?? 0) > 0;
}

export async function setWorkerStatus(
  db: DbClient,
  input: { tenantId: string; workerId: string; status: WorkerRegistryStatus; now?: string },
): Promise<boolean> {
  const now = input.now ?? nowIso();
  const res = await db.query(
    `UPDATE worker_registry SET status = ${ph(db.kind, 1)}, updated_at = ${ph(db.kind, 2)}
     WHERE tenant_id = ${ph(db.kind, 3)} AND worker_id = ${ph(db.kind, 4)}`,
    [input.status, now, input.tenantId, input.workerId],
  );
  return (res.rowCount ?? 0) > 0;
}

/**
 * Marks healthy workers whose last heartbeat is older than `staleAfterMs` as
 * `stale`. Optionally tenant scoped (otherwise all tenants). Returns the count.
 */
export async function markStaleWorkers(
  db: DbClient,
  input: { staleAfterMs: number; now?: Date; tenantId?: string },
): Promise<number> {
  const now = input.now ?? new Date();
  const cutoff = new Date(now.getTime() - input.staleAfterMs).toISOString();
  const nowIsoValue = now.toISOString();
  const res = input.tenantId
    ? await db.query(
        `UPDATE worker_registry SET status = 'stale', updated_at = ${ph(db.kind, 1)}
         WHERE tenant_id = ${ph(db.kind, 2)} AND status = 'healthy' AND last_heartbeat_at < ${ph(db.kind, 3)}`,
        [nowIsoValue, input.tenantId, cutoff],
      )
    : await db.query(
        `UPDATE worker_registry SET status = 'stale', updated_at = ${ph(db.kind, 1)}
         WHERE status = 'healthy' AND last_heartbeat_at < ${ph(db.kind, 2)}`,
        [nowIsoValue, cutoff],
      );
  return res.rowCount ?? 0;
}
