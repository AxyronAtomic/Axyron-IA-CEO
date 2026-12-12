import type { DbLike as DbClient } from "./common.ts";
import { jsonParam, nowIso, parseJson, ph } from "./common.ts";
import type { Priority, TaskStatus } from "@axyron/domain";

export interface TaskRow {
  id: string;
  tenant_id: string;
  goal_id: string;
  plan_id: string;
  parent_task_id: string | null;
  title: string;
  description: string;
  type: string;
  status: TaskStatus;
  priority: Priority;
  required_capabilities: string[];
  input: Record<string, unknown>;
  expected_output: Record<string, unknown>;
  policy_context: Record<string, unknown>;
  idempotency_key: string;
  assigned_worker_id: string | null;
  lease_id: string | null;
  lease_expires_at: string | null;
  attempt_count: number;
  max_attempts: number;
  last_error_code: string | null;
  blocked_reason: string | null;
  depends_on: string[];
  created_at: string;
  updated_at: string;
}

interface TaskDbRow {
  id: string;
  tenant_id: string;
  goal_id: string;
  plan_id: string;
  parent_task_id: string | null;
  title: string;
  description: string;
  type: string;
  status: TaskStatus;
  priority: Priority;
  required_capabilities_json: unknown;
  input_json: unknown;
  expected_output_json: unknown;
  policy_context_json: unknown;
  idempotency_key: string;
  assigned_worker_id: string | null;
  lease_id: string | null;
  lease_expires_at: string | null;
  attempt_count: number;
  max_attempts: number;
  last_error_code: string | null;
  blocked_reason: string | null;
  depends_on_json: unknown;
  created_at: string;
  updated_at: string;
}

function map(row: TaskDbRow): TaskRow {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    goal_id: row.goal_id,
    plan_id: row.plan_id,
    parent_task_id: row.parent_task_id ?? null,
    title: row.title,
    description: row.description,
    type: row.type,
    status: row.status,
    priority: row.priority,
    required_capabilities: parseJson<string[]>(row.required_capabilities_json, []),
    input: parseJson<Record<string, unknown>>(row.input_json, {}),
    expected_output: parseJson<Record<string, unknown>>(row.expected_output_json, {}),
    policy_context: parseJson<Record<string, unknown>>(row.policy_context_json, {}),
    idempotency_key: row.idempotency_key,
    assigned_worker_id: row.assigned_worker_id ?? null,
    lease_id: row.lease_id ?? null,
    lease_expires_at: row.lease_expires_at ?? null,
    attempt_count: Number(row.attempt_count ?? 0),
    max_attempts: Number(row.max_attempts ?? 3),
    last_error_code: row.last_error_code ?? null,
    blocked_reason: row.blocked_reason ?? null,
    depends_on: parseJson<string[]>(row.depends_on_json, []),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export interface CreateTaskInput {
  id: string;
  tenantId: string;
  goalId: string;
  planId: string;
  parentTaskId?: string | null;
  title: string;
  description?: string;
  type?: string;
  status?: TaskStatus;
  priority?: Priority;
  requiredCapabilities?: string[];
  input?: Record<string, unknown>;
  expectedOutput?: Record<string, unknown>;
  policyContext?: Record<string, unknown>;
  idempotencyKey: string;
  maxAttempts?: number;
  dependsOn?: string[];
}

export async function createTask(db: DbClient, input: CreateTaskInput): Promise<TaskRow> {
  const now = nowIso();
  const sql = `INSERT INTO tasks (
    id, tenant_id, goal_id, plan_id, parent_task_id, title, description, type, status, priority,
    required_capabilities_json, input_json, expected_output_json, policy_context_json,
    idempotency_key, assigned_worker_id, lease_id, lease_expires_at, attempt_count, max_attempts,
    last_error_code, blocked_reason, depends_on_json, created_at, updated_at
  ) VALUES (
    ${ph(db.kind, 1)}, ${ph(db.kind, 2)}, ${ph(db.kind, 3)}, ${ph(db.kind, 4)}, ${ph(db.kind, 5)},
    ${ph(db.kind, 6)}, ${ph(db.kind, 7)}, ${ph(db.kind, 8)}, ${ph(db.kind, 9)}, ${ph(db.kind, 10)},
    ${ph(db.kind, 11)}, ${ph(db.kind, 12)}, ${ph(db.kind, 13)}, ${ph(db.kind, 14)}, ${ph(db.kind, 15)},
    ${ph(db.kind, 16)}, ${ph(db.kind, 17)}, ${ph(db.kind, 18)}, ${ph(db.kind, 19)}, ${ph(db.kind, 20)},
    ${ph(db.kind, 21)}, ${ph(db.kind, 22)}, ${ph(db.kind, 23)}, ${ph(db.kind, 24)}, ${ph(db.kind, 25)}
  )`;
  await db.query(sql, [
    input.id,
    input.tenantId,
    input.goalId,
    input.planId,
    input.parentTaskId ?? null,
    input.title,
    input.description ?? "",
    input.type ?? "analysis",
    input.status ?? "pending",
    input.priority ?? "normal",
    jsonParam(input.requiredCapabilities ?? []),
    jsonParam(input.input ?? {}),
    jsonParam(input.expectedOutput ?? {}),
    jsonParam(input.policyContext ?? {}),
    input.idempotencyKey,
    null,
    null,
    null,
    0,
    input.maxAttempts ?? 3,
    null,
    null,
    jsonParam(input.dependsOn ?? []),
    now,
    now,
  ]);
  const row = await getTaskById(db, input.tenantId, input.id);
  if (!row) throw new Error("task insert failed");
  return row;
}

export async function getTaskById(db: DbClient, tenantId: string, taskId: string): Promise<TaskRow | null> {
  const res = await db.query<TaskDbRow>(
    `SELECT * FROM tasks WHERE tenant_id = ${ph(db.kind, 1)} AND id = ${ph(db.kind, 2)}`,
    [tenantId, taskId],
  );
  const row = res.rows[0];
  return row ? map(row) : null;
}

export async function getTaskByIdempotencyKey(db: DbClient, tenantId: string, idempotencyKey: string): Promise<TaskRow | null> {
  const res = await db.query<TaskDbRow>(
    `SELECT * FROM tasks WHERE tenant_id = ${ph(db.kind, 1)} AND idempotency_key = ${ph(db.kind, 2)} LIMIT 1`,
    [tenantId, idempotencyKey],
  );
  const row = res.rows[0];
  return row ? map(row) : null;
}

export async function listTasksByTenant(db: DbClient, tenantId: string): Promise<TaskRow[]> {
  const res = await db.query<TaskDbRow>(
    `SELECT * FROM tasks WHERE tenant_id = ${ph(db.kind, 1)} ORDER BY created_at DESC`,
    [tenantId],
  );
  return res.rows.map(map);
}

export async function listTasksByGoal(db: DbClient, tenantId: string, goalId: string): Promise<TaskRow[]> {
  const res = await db.query<TaskDbRow>(
    `SELECT * FROM tasks WHERE tenant_id = ${ph(db.kind, 1)} AND goal_id = ${ph(db.kind, 2)} ORDER BY created_at ASC`,
    [tenantId, goalId],
  );
  return res.rows.map(map);
}

export async function listTasksByPlan(db: DbClient, tenantId: string, planId: string): Promise<TaskRow[]> {
  const res = await db.query<TaskDbRow>(
    `SELECT * FROM tasks WHERE tenant_id = ${ph(db.kind, 1)} AND plan_id = ${ph(db.kind, 2)} ORDER BY created_at ASC`,
    [tenantId, planId],
  );
  return res.rows.map(map);
}

export async function updateTaskStatus(
  db: DbClient,
  tenantId: string,
  taskId: string,
  status: TaskStatus,
  extra?: { lastErrorCode?: string | null; blockedReason?: string | null },
): Promise<TaskRow | null> {
  const now = nowIso();
  const lastErrorCode = extra && "lastErrorCode" in extra ? extra.lastErrorCode ?? null : undefined;
  const blockedReason = extra && "blockedReason" in extra ? extra.blockedReason ?? null : undefined;
  if (lastErrorCode !== undefined && blockedReason !== undefined) {
    await db.query(
      `UPDATE tasks SET status = ${ph(db.kind, 1)}, last_error_code = ${ph(db.kind, 2)}, blocked_reason = ${ph(db.kind, 3)}, updated_at = ${ph(db.kind, 4)} WHERE tenant_id = ${ph(db.kind, 5)} AND id = ${ph(db.kind, 6)}`,
      [status, lastErrorCode, blockedReason, now, tenantId, taskId],
    );
  } else if (lastErrorCode !== undefined) {
    await db.query(
      `UPDATE tasks SET status = ${ph(db.kind, 1)}, last_error_code = ${ph(db.kind, 2)}, updated_at = ${ph(db.kind, 3)} WHERE tenant_id = ${ph(db.kind, 4)} AND id = ${ph(db.kind, 5)}`,
      [status, lastErrorCode, now, tenantId, taskId],
    );
  } else if (blockedReason !== undefined) {
    await db.query(
      `UPDATE tasks SET status = ${ph(db.kind, 1)}, blocked_reason = ${ph(db.kind, 2)}, updated_at = ${ph(db.kind, 3)} WHERE tenant_id = ${ph(db.kind, 4)} AND id = ${ph(db.kind, 5)}`,
      [status, blockedReason, now, tenantId, taskId],
    );
  } else {
    await db.query(
      `UPDATE tasks SET status = ${ph(db.kind, 1)}, updated_at = ${ph(db.kind, 2)} WHERE tenant_id = ${ph(db.kind, 3)} AND id = ${ph(db.kind, 4)}`,
      [status, now, tenantId, taskId],
    );
  }
  return getTaskById(db, tenantId, taskId);
}

