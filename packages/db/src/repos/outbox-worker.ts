import type { DbLike as DbClient } from "./common.ts";
import type { TransactionalDb } from "../types.ts";
import { jsonParam, nowIso, parseJson, ph } from "./common.ts";

/**
 * Outbox worker store (C02 Fase 1b) over `outbox_events`.
 *
 * Maps DB schema (001_init + 003_outbox_worker) to the queue worker port:
 * - OutboxRecord.id      <-> outbox_events.id (row/event id)
 * - OutboxRecord.eventId <-> outbox_events.id (business event id; same as row id in this schema)
 * - status mapping:
 *    pending   (DB pending, unlocked)
 *    processing(DB pending, locked_by set / lease active)  [represented as pending+lease; never stored as 'processing' due legacy CHECK]
 *    done      (DB published)
 *    failed    (DB failed)
 *    dead_letter (DB dead_letter)
 *
 * Concurrency note: claim uses a transaction (select candidates -> update) which is safe for the
 * single-process SQLite MVP and acceptable for PG MVP; it does NOT use FOR UPDATE SKIP LOCKED.
 * For high-concurrency PG, replace claim with a SKIP LOCKED CTE.
 */

export type WorkerOutboxStatus = "pending" | "processing" | "done" | "failed" | "dead_letter";

export interface OutboxWorkerRecord<TPayload = unknown> {
  id: string;
  eventId: string;
  eventType: string;
  payload: TPayload;
  status: WorkerOutboxStatus;
  attempts: number;
  maxAttempts: number;
  availableAt: Date;
  lockedAt: Date | null;
  lockedBy: string | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface OutboxDbRow {
  id: string;
  tenant_id?: string;
  event_type: string;
  payload_json: unknown;
  status: "pending" | "published" | "failed" | "dead_letter";
  available_at: string;
  published_at: string | null;
  attempts: number;
  max_attempts: number | null;
  locked_at: string | null;
  locked_by: string | null;
  last_error: string | null;
  processed_at?: string | null;
  occurred_at: string;
}

function toDate(v: string | null): Date | null {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

function toIso(d: Date): string {
  return d.toISOString();
}

function mapRecord(row: OutboxDbRow): OutboxWorkerRecord {
  const lockedAt = toDate(row.locked_at);
  const lockedBy = row.locked_by ?? null;
  let status: WorkerOutboxStatus;
  if (row.status === "published") status = "done";
  else if (row.status === "dead_letter") status = "dead_letter";
  else if (row.status === "failed") status = "failed";
  else status = lockedBy ? "processing" : "pending"; // pending + lease => processing

  return {
    id: row.id,
    eventId: row.id,
    eventType: row.event_type,
    payload: parseJson<unknown>(row.payload_json, null),
    status,
    attempts: Number(row.attempts ?? 0),
    maxAttempts: Number(row.max_attempts ?? 3),
    availableAt: toDate(row.available_at) ?? new Date(0),
    lockedAt,
    lockedBy,
    lastError: row.last_error ?? null,
    createdAt: toDate(row.occurred_at) ?? new Date(0),
    // schema has no updated_at; use processed_at/published_at/locked_at/occurred_at as best-effort
    updatedAt: toDate(row.processed_at ?? null) ?? toDate(row.published_at) ?? lockedAt ?? toDate(row.occurred_at) ?? new Date(0),
  };
}

export interface ClaimPendingParams {
  workerId: string;
  limit: number;
  leaseMs: number;
  now: Date;
  /** Optional tenant scope (recommended). When omitted, claims across tenants (legacy). */
  tenantId?: string;
}

export interface MarkDoneParams {
  id: string;
  workerId: string;
  now: Date;
  tenantId?: string;
}

export interface MarkFailedParams {
  id: string;
  workerId: string;
  now: Date;
  error: string;
  deadLetter: boolean;
  nextAvailableAt: Date;
  tenantId?: string;
}

export interface HeartbeatParams {
  workerId: string;
  leaseMs: number;
  now: Date;
  ids?: string[];
  tenantId?: string;
}

async function selectCandidates(db: DbClient, params: ClaimPendingParams): Promise<OutboxDbRow[]> {
  const now = toIso(params.now);
  const leaseCutoff = new Date(params.now.getTime() - params.leaseMs).toISOString();
  const limit = Math.max(0, Math.floor(params.limit));
  if (limit === 0) return [];

  const tenantClause = params.tenantId ? ` AND tenant_id = ${ph(db.kind, 5)}` : "";
  // Args are appended in textual placeholder order: SQLite '?' is positional, so each
  // occurrence (even of the same logical value) needs its own argument.
  const args: unknown[] = [now, leaseCutoff, leaseCutoff, now];
  if (params.tenantId) args.push(params.tenantId);
  args.push(limit);
  const limitPh = ph(db.kind, params.tenantId ? 6 : 5);

  // Dispatchable: pending/failed retryable and due, OR stale leased pending (expired lease)
  const sql = `SELECT * FROM outbox_events
    WHERE (
      (status IN ('pending','failed') AND available_at <= ${ph(db.kind, 1)} AND (locked_by IS NULL OR locked_at IS NULL OR locked_at <= ${ph(db.kind, 2)}))
      OR (status = 'pending' AND locked_by IS NOT NULL AND locked_at IS NOT NULL AND locked_at <= ${ph(db.kind, 3)} AND available_at <= ${ph(db.kind, 4)})
    )${tenantClause}
    ORDER BY available_at ASC
    LIMIT ${limitPh}`;

  const res = await db.query<OutboxDbRow>(sql, args);
  return res.rows;
}

export async function claimPendingOutboxEvents(db: DbClient | (DbClient & Partial<TransactionalDb>), params: ClaimPendingParams): Promise<OutboxWorkerRecord[]> {
  const run = async (client: DbClient): Promise<OutboxWorkerRecord[]> => {
    const candidates = await selectCandidates(client, params);
    const claimed: OutboxWorkerRecord[] = [];
    const now = toIso(params.now);
    for (const row of candidates) {
      // Re-check + claim atomically by conditional update (optimistic lease).
      const tenantClause = params.tenantId ? ` AND tenant_id = ${ph(client.kind, 6)}` : "";
      const args: unknown[] = [params.workerId, now, row.id, now];
      // lease cutoff for stale lease condition
      const leaseCutoff = new Date(params.now.getTime() - params.leaseMs).toISOString();
      args.push(leaseCutoff);
      if (params.tenantId) args.push(params.tenantId);

      const updateSql = `UPDATE outbox_events
        SET locked_by = ${ph(client.kind, 1)},
            locked_at = ${ph(client.kind, 2)},
            attempts = attempts + 1,
            status = 'pending'
        WHERE id = ${ph(client.kind, 3)}
          AND (
            (status IN ('pending','failed') AND available_at <= ${ph(client.kind, 4)} AND (locked_by IS NULL OR locked_at IS NULL OR locked_at <= ${ph(client.kind, 5)}))
          )${tenantClause}`;
      await client.query(updateSql, args);

      const fresh = await getOutboxWorkerEventById(client, row.id, params.tenantId);
      if (fresh && fresh.lockedBy === params.workerId && fresh.status === "processing") {
        // only include if this claim actually won
        if (fresh.lockedAt && Math.abs(fresh.lockedAt.getTime() - params.now.getTime()) <= params.leaseMs + 5000) {
          claimed.push(fresh);
        } else {
          claimed.push(fresh);
        }
      }
    }
    return claimed;
  };

  const txDb = db as DbClient & Partial<TransactionalDb>;
  if (typeof txDb.transaction === "function") {
    return txDb.transaction(async (tx) => run(tx));
  }
  return run(db);
}

export async function getOutboxWorkerEventById(db: DbClient, id: string, tenantId?: string): Promise<OutboxWorkerRecord | null> {
  if (tenantId) {
    const res = await db.query<OutboxDbRow>(
      `SELECT * FROM outbox_events WHERE id = ${ph(db.kind, 1)} AND tenant_id = ${ph(db.kind, 2)}`,
      [id, tenantId],
    );
    return res.rows[0] ? mapRecord(res.rows[0]) : null;
  }
  const res = await db.query<OutboxDbRow>(`SELECT * FROM outbox_events WHERE id = ${ph(db.kind, 1)}`, [id]);
  return res.rows[0] ? mapRecord(res.rows[0]) : null;
}

export async function markOutboxEventDone(db: DbClient, params: MarkDoneParams): Promise<void> {
  const now = toIso(params.now);
  const tenantClause = params.tenantId ? ` AND tenant_id = ${ph(db.kind, 4)}` : "";
  const args: unknown[] = [now, now, params.id];
  if (params.tenantId) args.push(params.tenantId);
  // Mark as published (terminal success). Idempotent: published stays published.
  await db.query(
    `UPDATE outbox_events
     SET status = 'published', published_at = COALESCE(published_at, ${ph(db.kind, 1)}), processed_at = COALESCE(processed_at, ${ph(db.kind, 2)}),
         locked_at = NULL, locked_by = NULL, last_error = NULL
     WHERE id = ${ph(db.kind, 3)}${tenantClause}`,
    args,
  );
}

export async function markOutboxEventFailed(db: DbClient, params: MarkFailedParams): Promise<void> {
  const next = toIso(params.nextAvailableAt);
  if (params.deadLetter) {
    const args: unknown[] = [params.error, next, next, params.id, params.workerId];
    if (params.tenantId) args.push(params.tenantId);
    const tenantPh = params.tenantId ? ` AND tenant_id = ${ph(db.kind, 6)}` : "";
    await db.query(
      `UPDATE outbox_events
       SET status = 'dead_letter', last_error = ${ph(db.kind, 1)}, available_at = ${ph(db.kind, 2)},
           locked_at = NULL, locked_by = NULL, processed_at = COALESCE(processed_at, ${ph(db.kind, 3)})
       WHERE id = ${ph(db.kind, 4)} AND (locked_by = ${ph(db.kind, 5)} OR locked_by IS NULL)${tenantPh}`,
      args,
    );
    return;
  }

  // Retryable failure: move to failed with next availableAt and clear lease.
  const args: unknown[] = [params.error, next, params.id, params.workerId];
  if (params.tenantId) args.push(params.tenantId);
  const tenantPh = params.tenantId ? ` AND tenant_id = ${ph(db.kind, 5)}` : "";
  await db.query(
    `UPDATE outbox_events
     SET status = 'failed', last_error = ${ph(db.kind, 1)}, available_at = ${ph(db.kind, 2)},
         locked_at = NULL, locked_by = NULL
     WHERE id = ${ph(db.kind, 3)} AND (locked_by = ${ph(db.kind, 4)} OR locked_by IS NULL)${tenantPh}`,
    args,
  );
}

export async function heartbeatOutboxEvents(db: DbClient, params: HeartbeatParams): Promise<number> {
  const now = toIso(params.now);
  // Extend lease by setting locked_at = now (worker owns lease; dispatcher checks expiry by locked_at+leaseMs).
  if (params.ids && params.ids.length > 0) {
    let count = 0;
    for (const id of params.ids) {
      const args: unknown[] = [now, id, params.workerId];
      if (params.tenantId) args.push(params.tenantId);
      const tenantPh = params.tenantId ? ` AND tenant_id = ${ph(db.kind, 4)}` : "";
      await db.query(
        `UPDATE outbox_events SET locked_at = ${ph(db.kind, 1)}
         WHERE id = ${ph(db.kind, 2)} AND locked_by = ${ph(db.kind, 3)} AND status = 'pending'${tenantPh}`,
        args,
      );
      // We don't know rowCount from DbClient interface; count optimistically.
      count++;
    }
    return count;
  }

  const args: unknown[] = [now, params.workerId];
  if (params.tenantId) args.push(params.tenantId);
  const tenantPh = params.tenantId ? ` AND tenant_id = ${ph(db.kind, 3)}` : "";
  await db.query(
    `UPDATE outbox_events SET locked_at = ${ph(db.kind, 1)}
     WHERE locked_by = ${ph(db.kind, 2)} AND status = 'pending'${tenantPh}`,
    args,
  );
  return 0;
}

export async function isOutboxEventProcessed(db: DbClient, eventId: string, tenantId?: string): Promise<boolean> {
  if (tenantId) {
    const res = await db.query<{ id: string }>(
      `SELECT id FROM outbox_events WHERE tenant_id = ${ph(db.kind, 1)} AND id = ${ph(db.kind, 2)} AND status = 'published' LIMIT 1`,
      [tenantId, eventId],
    );
    return (res.rows.length ?? 0) > 0;
  }
  const res = await db.query<{ id: string }>(
    `SELECT id FROM outbox_events WHERE id = ${ph(db.kind, 1)} AND status = 'published' LIMIT 1`,
    [eventId],
  );
  return (res.rows.length ?? 0) > 0;
}

/**
 * Convenience adapter shaped like queue OutboxStore port.
 * Tenant scope is optional but recommended; pass tenantId to avoid cross-tenant claims.
 */
export function createDbOutboxWorkerStore(db: DbClient | (DbClient & Partial<TransactionalDb>), opts?: { tenantId?: string }) {
  const tenantScope: { tenantId?: string } = opts?.tenantId === undefined ? {} : { tenantId: opts.tenantId };
  return {
    async claimPending(params: { workerId: string; limit: number; leaseMs: number; now: Date }) {
      return claimPendingOutboxEvents(db, { ...params, ...tenantScope });
    },
    async markDone(params: { id: string; workerId: string; now: Date }) {
      return markOutboxEventDone(db, { ...params, ...tenantScope });
    },
    async markFailed(params: { id: string; workerId: string; now: Date; error: string; deadLetter: boolean; nextAvailableAt: Date }) {
      return markOutboxEventFailed(db, { ...params, ...tenantScope });
    },
    async heartbeat(params: { workerId: string; leaseMs: number; now: Date; ids?: string[] }) {
      await heartbeatOutboxEvents(db, { ...params, ...tenantScope });
    },
    async isEventProcessed(eventId: string) {
      return isOutboxEventProcessed(db, eventId, opts?.tenantId);
    },
  };
}

/**
 * Requeues a dead-lettered (or retry-exhausted failed) outbox event so the
 * worker can process it again. Tenant scoped; returns null when the event does
 * not exist in the tenant or is not in a requeueable state.
 */
export async function requeueOutboxEvent(
  db: DbClient,
  input: { tenantId: string; id: string; now?: Date },
): Promise<OutboxWorkerRecord | null> {
  const existing = await getOutboxWorkerEventById(db, input.id, input.tenantId);
  if (!existing || (existing.status !== "dead_letter" && existing.status !== "failed")) return null;
  const now = (input.now ?? new Date()).toISOString();
  await db.query(
    `UPDATE outbox_events
     SET status = 'pending', attempts = 0, locked_at = NULL, locked_by = NULL,
         last_error = NULL, processed_at = NULL, published_at = NULL, available_at = ${ph(db.kind, 1)}
     WHERE tenant_id = ${ph(db.kind, 2)} AND id = ${ph(db.kind, 3)} AND status IN ('dead_letter','failed')`,
    [now, input.tenantId, input.id],
  );
  return getOutboxWorkerEventById(db, input.id, input.tenantId);
}
