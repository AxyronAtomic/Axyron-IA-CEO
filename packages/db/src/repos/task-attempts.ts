/**
 * Task execution attempts and leases (C02, T-05).
 * Backed by the `task_attempts` table and the lease columns of `tasks`.
 */
import type { DbLike as DbClient } from "./common.ts";
import { jsonParam, nowIso, parseJson, ph } from "./common.ts";

export type TaskAttemptStatus = "started" | "succeeded" | "failed" | "cancelled" | "timed_out";

export interface TaskAttemptRow {
  id: string;
  tenant_id: string;
  task_id: string;
  attempt_no: number;
  worker_id: string | null;
  status: TaskAttemptStatus;
  input_snapshot: Record<string, unknown>;
  output_snapshot: Record<string, unknown> | null;
  error_code: string | null;
  error_text: string | null;
  started_at: string;
  ended_at: string | null;
}

interface TaskAttemptDbRow {
  id: string;
  tenant_id: string;
  task_id: string;
  attempt_no: number;
  worker_id: string | null;
  status: TaskAttemptStatus;
  input_snapshot_json: unknown;
  output_snapshot_json: unknown;
  error_code: string | null;
  error_text: string | null;
  started_at: string;
  ended_at: string | null;
}

function map(row: TaskAttemptDbRow): TaskAttemptRow {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    task_id: row.task_id,
    attempt_no: row.attempt_no,
    worker_id: row.worker_id,
    status: row.status,
    input_snapshot: parseJson<Record<string, unknown>>(row.input_snapshot_json, {}),
    output_snapshot: row.output_snapshot_json === null ? null : parseJson<Record<string, unknown>>(row.output_snapshot_json, {}),
    error_code: row.error_code,
    error_text: row.error_text,
    started_at: row.started_at,
    ended_at: row.ended_at,
  };
}

/**
 * Records an attempt outcome. `task_attempts` is append-only (DB triggers), so
 * rows are written once with their final status.
 */
export async function recordTaskAttempt(
  db: DbClient,
  input: {
    id: string;
    tenantId: string;
    taskId: string;
    attemptNo: number;
    workerId?: string;
    status: Exclude<TaskAttemptStatus, "started">;
    inputSnapshot?: Record<string, unknown>;
    outputSnapshot?: Record<string, unknown>;
    errorCode?: string | null;
    errorText?: string | null;
    startedAt: string;
    endedAt?: string;
  },
): Promise<TaskAttemptRow> {
  const endedAt = input.endedAt ?? nowIso();
  await db.query(
    `INSERT INTO task_attempts (id, tenant_id, task_id, attempt_no, worker_id, status, input_snapshot_json,
       output_snapshot_json, error_code, error_text, started_at, ended_at)
     VALUES (${ph(db.kind, 1)}, ${ph(db.kind, 2)}, ${ph(db.kind, 3)}, ${ph(db.kind, 4)}, ${ph(db.kind, 5)},
       ${ph(db.kind, 6)}, ${ph(db.kind, 7)}, ${ph(db.kind, 8)}, ${ph(db.kind, 9)}, ${ph(db.kind, 10)},
       ${ph(db.kind, 11)}, ${ph(db.kind, 12)})`,
    [
      input.id, input.tenantId, input.taskId, input.attemptNo, input.workerId ?? null,
      input.status, jsonParam(input.inputSnapshot ?? {}), jsonParam(input.outputSnapshot ?? {}),
      input.errorCode ?? null, input.errorText ?? null, input.startedAt, endedAt,
    ],
  );
  const row = await getTaskAttemptById(db, input.tenantId, input.id);
  if (!row) throw new Error("task attempt insert failed");
  return row;
}

export async function getTaskAttemptById(db: DbClient, tenantId: string, id: string): Promise<TaskAttemptRow | null> {
  const res = await db.query<TaskAttemptDbRow>(
    `SELECT * FROM task_attempts WHERE tenant_id = ${ph(db.kind, 1)} AND id = ${ph(db.kind, 2)}`,
    [tenantId, id],
  );
  const row = res.rows[0];
  return row ? map(row) : null;
}

export async function listTaskAttemptsByTask(db: DbClient, tenantId: string, taskId: string): Promise<TaskAttemptRow[]> {
  const res = await db.query<TaskAttemptDbRow>(
    `SELECT * FROM task_attempts WHERE tenant_id = ${ph(db.kind, 1)} AND task_id = ${ph(db.kind, 2)} ORDER BY attempt_no ASC`,
    [tenantId, taskId],
  );
  return res.rows.map(map);
}

/** Sets the lease on a task only when it is still in `fromStatus`. */
export async function setTaskLease(
  db: DbClient,
  input: { tenantId: string; taskId: string; workerId: string; leaseId: string; leaseExpiresAt: string; fromStatus: string; toStatus: string; updatedAt?: string },
): Promise<boolean> {
  const res = await db.query<{ id: string }>(
    `UPDATE tasks SET status = ${ph(db.kind, 1)}, assigned_worker_id = ${ph(db.kind, 2)}, lease_id = ${ph(db.kind, 3)},
       lease_expires_at = ${ph(db.kind, 4)}, updated_at = ${ph(db.kind, 5)}
     WHERE tenant_id = ${ph(db.kind, 6)} AND id = ${ph(db.kind, 7)} AND status = ${ph(db.kind, 8)}`,
    [
      input.toStatus,
      input.workerId,
      input.leaseId,
      input.leaseExpiresAt,
      input.updatedAt ?? nowIso(),
      input.tenantId,
      input.taskId,
      input.fromStatus,
    ],
  );
  return (res.rowCount ?? res.rows.length) > 0;
}

/** Clears the lease and moves the task to `status`, recording the attempt count. */
export async function releaseTaskLease(
  db: DbClient,
  input: { tenantId: string; taskId: string; status: string; attemptCount: number; updatedAt?: string },
): Promise<void> {
  await db.query(
    `UPDATE tasks SET status = ${ph(db.kind, 1)}, attempt_count = ${ph(db.kind, 2)}, assigned_worker_id = NULL,
       lease_id = NULL, lease_expires_at = NULL, updated_at = ${ph(db.kind, 3)}
     WHERE tenant_id = ${ph(db.kind, 4)} AND id = ${ph(db.kind, 5)}`,
    [input.status, input.attemptCount, input.updatedAt ?? nowIso(), input.tenantId, input.taskId],
  );
}
