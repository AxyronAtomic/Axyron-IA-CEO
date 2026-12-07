import type { DbLike as DbClient } from "./common.ts";
import { jsonParam, nowIso, parseJson, ph } from "./common.ts";
import type { GoalStatus, Priority } from "@axyron/domain";

export interface GoalRow {
  id: string;
  tenant_id: string;
  project_id: string | null;
  title: string;
  objective: string;
  status: GoalStatus;
  priority: Priority;
  success_criteria: unknown;
  constraints: Record<string, unknown>;
  requested_by: string | null;
  assigned_agent_id: string | null;
  current_plan_id: string | null;
  context_summary: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

interface GoalDbRow {
  id: string;
  tenant_id: string;
  project_id: string | null;
  title: string;
  objective: string;
  status: GoalStatus;
  priority: Priority;
  success_criteria_json: unknown;
  constraints_json: unknown;
  requested_by: string | null;
  assigned_agent_id: string | null;
  current_plan_id: string | null;
  context_summary: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

function map(row: GoalDbRow): GoalRow {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    project_id: row.project_id ?? null,
    title: row.title,
    objective: row.objective,
    status: row.status,
    priority: row.priority,
    success_criteria: parseJson<unknown>(row.success_criteria_json, []),
    constraints: parseJson<Record<string, unknown>>(row.constraints_json, {}),
    requested_by: row.requested_by ?? null,
    assigned_agent_id: row.assigned_agent_id ?? null,
    current_plan_id: row.current_plan_id ?? null,
    context_summary: row.context_summary ?? null,
    completed_at: row.completed_at ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export interface CreateGoalInput {
  id: string;
  tenantId: string;
  projectId?: string | null;
  title: string;
  objective: string;
  status?: GoalStatus;
  priority?: Priority;
  successCriteria: unknown;
  constraints?: Record<string, unknown>;
  requestedBy?: string | null;
  assignedAgentId?: string | null;
  currentPlanId?: string | null;
  contextSummary?: string | null;
}

export async function createGoal(db: DbClient, input: CreateGoalInput): Promise<GoalRow> {
  const now = nowIso();
  const sql = `INSERT INTO goals (
    id, tenant_id, project_id, title, objective, status, priority,
    success_criteria_json, constraints_json, requested_by, assigned_agent_id,
    current_plan_id, context_summary, completed_at, created_at, updated_at
  ) VALUES (
    ${ph(db.kind, 1)}, ${ph(db.kind, 2)}, ${ph(db.kind, 3)}, ${ph(db.kind, 4)}, ${ph(db.kind, 5)},
    ${ph(db.kind, 6)}, ${ph(db.kind, 7)}, ${ph(db.kind, 8)}, ${ph(db.kind, 9)}, ${ph(db.kind, 10)},
    ${ph(db.kind, 11)}, ${ph(db.kind, 12)}, ${ph(db.kind, 13)}, ${ph(db.kind, 14)}, ${ph(db.kind, 15)}, ${ph(db.kind, 16)}
  )`;
  await db.query(sql, [
    input.id,
    input.tenantId,
    input.projectId ?? null,
    input.title,
    input.objective,
    input.status ?? "draft",
    input.priority ?? "normal",
    jsonParam(input.successCriteria),
    jsonParam(input.constraints ?? {}),
    input.requestedBy ?? null,
    input.assignedAgentId ?? null,
    input.currentPlanId ?? null,
    input.contextSummary ?? null,
    null,
    now,
    now,
  ]);
  const row = await getGoalById(db, input.tenantId, input.id);
  if (!row) throw new Error("goal insert failed");
  return row;
}

export async function getGoalById(db: DbClient, tenantId: string, goalId: string): Promise<GoalRow | null> {
  const res = await db.query<GoalDbRow>(
    `SELECT * FROM goals WHERE tenant_id = ${ph(db.kind, 1)} AND id = ${ph(db.kind, 2)}`,
    [tenantId, goalId],
  );
  const row = res.rows[0];
  return row ? map(row) : null;
}

export async function listGoalsByTenant(db: DbClient, tenantId: string): Promise<GoalRow[]> {
  const res = await db.query<GoalDbRow>(
    `SELECT * FROM goals WHERE tenant_id = ${ph(db.kind, 1)} ORDER BY created_at DESC`,
    [tenantId],
  );
  return res.rows.map(map);
}

export async function updateGoalStatus(
  db: DbClient,
  tenantId: string,
  goalId: string,
  status: GoalStatus,
  extra?: { completedAt?: string | null; contextSummary?: string | null },
): Promise<GoalRow | null> {
  const now = nowIso();
  const completedAt = extra && "completedAt" in extra ? extra.completedAt ?? null : undefined;
  const contextSummary = extra && "contextSummary" in extra ? extra.contextSummary ?? null : undefined;
  // Build a small fixed update; callers pass known fields.
  if (completedAt !== undefined && contextSummary !== undefined) {
    await db.query(
      `UPDATE goals SET status = ${ph(db.kind, 1)}, completed_at = ${ph(db.kind, 2)}, context_summary = ${ph(db.kind, 3)}, updated_at = ${ph(db.kind, 4)} WHERE tenant_id = ${ph(db.kind, 5)} AND id = ${ph(db.kind, 6)}`,
      [status, completedAt, contextSummary, now, tenantId, goalId],
    );
  } else if (completedAt !== undefined) {
    await db.query(
      `UPDATE goals SET status = ${ph(db.kind, 1)}, completed_at = ${ph(db.kind, 2)}, updated_at = ${ph(db.kind, 3)} WHERE tenant_id = ${ph(db.kind, 4)} AND id = ${ph(db.kind, 5)}`,
      [status, completedAt, now, tenantId, goalId],
    );
  } else if (contextSummary !== undefined) {
    await db.query(
      `UPDATE goals SET status = ${ph(db.kind, 1)}, context_summary = ${ph(db.kind, 2)}, updated_at = ${ph(db.kind, 3)} WHERE tenant_id = ${ph(db.kind, 4)} AND id = ${ph(db.kind, 5)}`,
      [status, contextSummary, now, tenantId, goalId],
    );
  } else {
    await db.query(
      `UPDATE goals SET status = ${ph(db.kind, 1)}, updated_at = ${ph(db.kind, 2)} WHERE tenant_id = ${ph(db.kind, 3)} AND id = ${ph(db.kind, 4)}`,
      [status, now, tenantId, goalId],
    );
  }
  return getGoalById(db, tenantId, goalId);
}

export async function setGoalCurrentPlan(db: DbClient, tenantId: string, goalId: string, planId: string | null): Promise<GoalRow | null> {
  const now = nowIso();
  await db.query(
    `UPDATE goals SET current_plan_id = ${ph(db.kind, 1)}, updated_at = ${ph(db.kind, 2)} WHERE tenant_id = ${ph(db.kind, 3)} AND id = ${ph(db.kind, 4)}`,
    [planId, now, tenantId, goalId],
  );
  return getGoalById(db, tenantId, goalId);
}

