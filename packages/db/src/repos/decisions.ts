import type { DbLike as DbClient } from "./common.ts";
import { jsonParam, nowIso, parseJson, ph } from "./common.ts";

export interface DecisionRow {
  id: string;
  tenant_id: string;
  goal_id: string | null;
  plan_id: string | null;
  task_id: string | null;
  actor_type: string;
  actor_id: string;
  decision_type: string;
  summary: string;
  rationale: string;
  input_refs: unknown[];
  output: Record<string, unknown>;
  created_at: string;
}

interface DecisionDbRow {
  id: string;
  tenant_id: string;
  goal_id: string | null;
  plan_id: string | null;
  task_id: string | null;
  actor_type: string;
  actor_id: string;
  decision_type: string;
  summary: string;
  rationale: string;
  input_refs_json: unknown;
  output_json: unknown;
  created_at: string;
}

function map(row: DecisionDbRow): DecisionRow {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    goal_id: row.goal_id ?? null,
    plan_id: row.plan_id ?? null,
    task_id: row.task_id ?? null,
    actor_type: row.actor_type,
    actor_id: row.actor_id,
    decision_type: row.decision_type,
    summary: row.summary,
    rationale: row.rationale,
    input_refs: parseJson<unknown[]>(row.input_refs_json, []),
    output: parseJson<Record<string, unknown>>(row.output_json, {}),
    created_at: row.created_at,
  };
}

export interface InsertDecisionInput {
  id: string;
  tenantId: string;
  goalId?: string | null;
  planId?: string | null;
  taskId?: string | null;
  actorType: "human" | "agent" | "system" | "policy";
  actorId: string;
  decisionType: string;
  summary: string;
  rationale?: string;
  inputRefs?: unknown[];
  output?: Record<string, unknown>;
  createdAt?: string;
}

export async function insertDecision(db: DbClient, input: InsertDecisionInput): Promise<DecisionRow> {
  const createdAt = input.createdAt ?? nowIso();
  await db.query(
    `INSERT INTO decisions (
      id, tenant_id, goal_id, plan_id, task_id, actor_type, actor_id, decision_type,
      summary, rationale, input_refs_json, output_json, created_at
    ) VALUES (
      ${ph(db.kind, 1)}, ${ph(db.kind, 2)}, ${ph(db.kind, 3)}, ${ph(db.kind, 4)}, ${ph(db.kind, 5)},
      ${ph(db.kind, 6)}, ${ph(db.kind, 7)}, ${ph(db.kind, 8)}, ${ph(db.kind, 9)}, ${ph(db.kind, 10)},
      ${ph(db.kind, 11)}, ${ph(db.kind, 12)}, ${ph(db.kind, 13)}
    )`,
    [
      input.id,
      input.tenantId,
      input.goalId ?? null,
      input.planId ?? null,
      input.taskId ?? null,
      input.actorType,
      input.actorId,
      input.decisionType,
      input.summary,
      input.rationale ?? "",
      jsonParam(input.inputRefs ?? []),
      jsonParam(input.output ?? {}),
      createdAt,
    ],
  );
  const row = await getDecisionById(db, input.tenantId, input.id);
  if (!row) throw new Error("decision insert failed");
  return row;
}

export async function getDecisionById(db: DbClient, tenantId: string, id: string): Promise<DecisionRow | null> {
  const res = await db.query<DecisionDbRow>(
    `SELECT * FROM decisions WHERE tenant_id = ${ph(db.kind, 1)} AND id = ${ph(db.kind, 2)}`,
    [tenantId, id],
  );
  return res.rows[0] ? map(res.rows[0]) : null;
}

export async function listDecisionsByTenant(db: DbClient, tenantId: string): Promise<DecisionRow[]> {
  const res = await db.query<DecisionDbRow>(
    `SELECT * FROM decisions WHERE tenant_id = ${ph(db.kind, 1)} ORDER BY created_at DESC`,
    [tenantId],
  );
  return res.rows.map(map);
}
