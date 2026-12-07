import type { DbLike as DbClient } from "./common.ts";
import { jsonParam, nowIso, parseJson, ph } from "./common.ts";
import type { PlanStatus, RiskLevel } from "@axyron/domain";

export interface PlanRow {
  id: string;
  tenant_id: string;
  goal_id: string;
  version: number;
  status: PlanStatus;
  parent_plan_id: string | null;
  trigger: string;
  rationale: string;
  assumptions: unknown[];
  risk_level: RiskLevel;
  created_by_type: string;
  created_by_id: string;
  created_at: string;
}

interface PlanDbRow {
  id: string;
  tenant_id: string;
  goal_id: string;
  version: number;
  status: PlanStatus;
  parent_plan_id: string | null;
  trigger: string;
  rationale: string;
  assumptions_json: unknown;
  risk_level: RiskLevel;
  created_by_type: string;
  created_by_id: string;
  created_at: string;
}

function map(row: PlanDbRow): PlanRow {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    goal_id: row.goal_id,
    version: Number(row.version),
    status: row.status,
    parent_plan_id: row.parent_plan_id ?? null,
    trigger: row.trigger,
    rationale: row.rationale,
    assumptions: parseJson<unknown[]>(row.assumptions_json, []),
    risk_level: row.risk_level,
    created_by_type: row.created_by_type,
    created_by_id: row.created_by_id,
    created_at: row.created_at,
  };
}

export interface CreatePlanInput {
  id: string;
  tenantId: string;
  goalId: string;
  version: number;
  status?: PlanStatus;
  parentPlanId?: string | null;
  trigger: "initial" | "replan" | "manual" | "policy";
  rationale: string;
  assumptions?: unknown[];
  riskLevel?: RiskLevel;
  createdByType: "human" | "system" | "agent";
  createdById: string;
}

export async function createPlan(db: DbClient, input: CreatePlanInput): Promise<PlanRow> {
  const now = nowIso();
  const sql = `INSERT INTO plans (
    id, tenant_id, goal_id, version, status, parent_plan_id, trigger, rationale,
    assumptions_json, risk_level, created_by_type, created_by_id, created_at
  ) VALUES (
    ${ph(db.kind, 1)}, ${ph(db.kind, 2)}, ${ph(db.kind, 3)}, ${ph(db.kind, 4)}, ${ph(db.kind, 5)},
    ${ph(db.kind, 6)}, ${ph(db.kind, 7)}, ${ph(db.kind, 8)}, ${ph(db.kind, 9)}, ${ph(db.kind, 10)},
    ${ph(db.kind, 11)}, ${ph(db.kind, 12)}, ${ph(db.kind, 13)}
  )`;
  await db.query(sql, [
    input.id,
    input.tenantId,
    input.goalId,
    input.version,
    input.status ?? "draft",
    input.parentPlanId ?? null,
    input.trigger,
    input.rationale,
    jsonParam(input.assumptions ?? []),
    input.riskLevel ?? "low",
    input.createdByType,
    input.createdById,
    now,
  ]);
  const row = await getPlanById(db, input.tenantId, input.id);
  if (!row) throw new Error("plan insert failed");
  return row;
}

export async function getPlanById(db: DbClient, tenantId: string, planId: string): Promise<PlanRow | null> {
  const res = await db.query<PlanDbRow>(
    `SELECT * FROM plans WHERE tenant_id = ${ph(db.kind, 1)} AND id = ${ph(db.kind, 2)}`,
    [tenantId, planId],
  );
  const row = res.rows[0];
  return row ? map(row) : null;
}

export async function listPlansByGoal(db: DbClient, tenantId: string, goalId: string): Promise<PlanRow[]> {
  const res = await db.query<PlanDbRow>(
    `SELECT * FROM plans WHERE tenant_id = ${ph(db.kind, 1)} AND goal_id = ${ph(db.kind, 2)} ORDER BY version ASC`,
    [tenantId, goalId],
  );
  return res.rows.map(map);
}

export async function updatePlanStatus(db: DbClient, tenantId: string, planId: string, status: PlanStatus): Promise<PlanRow | null> {
  // plans are versioned/mostly immutable; status is a controlled lifecycle field.
  await db.query(
    `UPDATE plans SET status = ${ph(db.kind, 1)} WHERE tenant_id = ${ph(db.kind, 2)} AND id = ${ph(db.kind, 3)}`,
    [status, tenantId, planId],
  );
  return getPlanById(db, tenantId, planId);
}

export async function getNextPlanVersion(db: DbClient, tenantId: string, goalId: string): Promise<number> {
  const res = await db.query<{ max_version: number | string | null }>(
    `SELECT MAX(version) AS max_version FROM plans WHERE tenant_id = ${ph(db.kind, 1)} AND goal_id = ${ph(db.kind, 2)}`,
    [tenantId, goalId],
  );
  const raw = res.rows[0]?.max_version;
  const max = raw === null || raw === undefined ? 0 : Number(raw);
  return (Number.isFinite(max) ? max : 0) + 1;
}

