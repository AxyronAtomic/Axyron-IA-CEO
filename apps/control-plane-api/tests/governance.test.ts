/**
 * Governance limits (C02): `constraints.max_actions` budget and
 * `constraints.autonomy_level` gating for replan.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { startServer, type StartedApiServer } from "../src/main.ts";

const OWNER_TOKEN = "example-owner-token";
const TENANT = "tenant_local_owner";

function makeConfig() {
  return {
    appEnv: "test",
    port: 0,
    logLevel: "error" as const,
    requestIdHeader: "x-request-id",
    authMode: "local-owner" as const,
    dbProfile: "local-sqlite" as const,
    sqlitePath: ":memory:",
    databaseUrl: undefined,
    pg: { host: "127.0.0.1", port: 5432, database: "axyron", user: "axyron", password: undefined },
    artifactsDir: "./data/artifacts",
    defaultMaxReplans: 3,
    defaultTaskMaxAttempts: 3,
    localOwner: {
      token: OWNER_TOKEN,
      sessionSecret: "example-session-secret",
      tenantId: TENANT,
      userId: "user_local_owner",
      email: "owner@local.axyron",
    },
  };
}

async function boot(t: test.TestContext): Promise<StartedApiServer> {
  const server = await startServer({ port: 0, host: "127.0.0.1", config: makeConfig() });
  t.after(async () => {
    await server.close();
  });
  return server;
}

function authHeaders(extra: Record<string, string> = {}) {
  return {
    "content-type": "application/json",
    authorization: `Bearer ${OWNER_TOKEN}`,
    "x-tenant-id": TENANT,
    ...extra,
  };
}

async function postJson(url: string, body: unknown, headers: Record<string, string> = authHeaders()) {
  const res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
  const json = (await res.json()) as any;
  return { res, json };
}

const baseGoal = {
  title: "Governance goal",
  objective: "limits",
  success_criteria: [{ id: "c1", type: "manual_attestation", description: "x", required: true }],
};

test("max_actions budget blocks extra tasks", async (t) => {
  const server = await boot(t);

  const goalRes = await postJson(`${server.url}/v1/goals`, {
    ...baseGoal,
    constraints: { max_actions: 1 },
  });
  assert.equal(goalRes.res.status, 201);
  const goalId = goalRes.json.data.goal.id as string;

  const planRes = await postJson(`${server.url}/v1/goals/${goalId}/plans`, {
    rationale: "one task",
    tasks: [{ title: "t1" }],
  });
  assert.equal(planRes.res.status, 201);
  const planId = planRes.json.data.plan.id as string;

  const extra = await postJson(`${server.url}/v1/plans/${planId}/tasks`, { title: "t2" });
  assert.equal(extra.res.status, 409);
  assert.equal(extra.json.error.code, "BUDGET_EXCEEDED");
  assert.equal(extra.json.error.details.max_actions, 1);

  // Initial plan over budget is rejected atomically (no goal/outbox side effects).
  const countRows = async (table: "outbox_events" | "audit_events"): Promise<number> => {
    const res = await server.db.query<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`);
    return Number(res.rows[0]?.n ?? 0);
  };
  const outboxBefore = await countRows("outbox_events");
  const auditBefore = await countRows("audit_events");
  const over = await postJson(`${server.url}/v1/goals`, {
    ...baseGoal,
    title: "Over budget",
    constraints: { max_actions: 1 },
    create_initial_plan: true,
    plan: { rationale: "two tasks", tasks: [{ title: "a" }, { title: "b" }] },
  });
  assert.equal(over.res.status, 409);
  assert.equal(over.json.error.code, "BUDGET_EXCEEDED");
  assert.equal(await countRows("outbox_events"), outboxBefore, "rolled back mutation must not leave outbox events");
  assert.equal(await countRows("audit_events"), auditBefore, "rolled back mutation must not leave audit events");
});

test("supervised autonomy requires an approved approval for replan", async (t) => {
  const server = await boot(t);

  const goalRes = await postJson(`${server.url}/v1/goals`, {
    ...baseGoal,
    constraints: { autonomy_level: "supervised" },
  });
  assert.equal(goalRes.res.status, 201);
  const goalId = goalRes.json.data.goal.id as string;

  const planRes = await postJson(`${server.url}/v1/goals/${goalId}/plans`, {
    rationale: "plan",
    tasks: [{ title: "t1" }],
  });
  assert.equal(planRes.res.status, 201);

  for (const to_status of ["in_progress", "evaluating", "failed"]) {
    const r = await postJson(`${server.url}/v1/goals/${goalId}/transition`, { to_status });
    assert.equal(r.res.status, 200, `transition to ${to_status}: ${JSON.stringify(r.json)}`);
  }

  const denied = await postJson(`${server.url}/v1/goals/${goalId}/replan`, { summary: "blocked" });
  assert.equal(denied.res.status, 409);
  assert.equal(denied.json.error.code, "APPROVAL_REQUIRED");
  assert.equal(denied.json.error.details.approval_action, "goal.replan");

  const approvalReq = await postJson(`${server.url}/v1/approvals`, {
    goal_id: goalId,
    reason: "approve replan",
    action: "goal.replan",
    risk_level: "medium",
  });
  assert.equal(approvalReq.res.status, 201);
  const approvalId = approvalReq.json.data.approval.id as string;
  const hash = approvalReq.json.data.approval.payload_hash as string;

  const decision = await postJson(`${server.url}/v1/approvals/${approvalId}/decision`, {
    decision: "approve",
    payload_hash: hash,
  });
  assert.equal(decision.res.status, 200);

  const allowed = await postJson(`${server.url}/v1/goals/${goalId}/replan`, { summary: "approved" });
  assert.equal(allowed.res.status, 201);
  assert.equal(allowed.json.data.goal.status, "planned");
  assert.equal(allowed.json.data.plan.version, 2);
});

test("goal constraints are validated", async (t) => {
  const server = await boot(t);

  const badAutonomy = await postJson(`${server.url}/v1/goals`, {
    ...baseGoal,
    constraints: { autonomy_level: "yolo" },
  });
  assert.equal(badAutonomy.res.status, 400);

  const badBudget = await postJson(`${server.url}/v1/goals`, {
    ...baseGoal,
    constraints: { max_actions: -1 },
  });
  assert.equal(badBudget.res.status, 400);
});


test("policy gate: evaluate endpoint and high-risk task creation requires approval", async (t) => {
  const server = await boot(t);

  const allow = await postJson(`${server.url}/v1/policies/evaluate`, {
    action: { type: "task.create", risk_level: "low" },
  });
  assert.equal(allow.res.status, 200);
  assert.equal(allow.json.data.decision, "allow");

  const payment = await postJson(`${server.url}/v1/policies/evaluate`, {
    action: { type: "payment.execute", risk_level: "high" },
  });
  assert.equal(payment.json.data.decision, "require_approval");

  const crossTenant = await postJson(`${server.url}/v1/policies/evaluate`, {
    action: { type: "task.create", tenant_id: "tenant_other" },
  });
  assert.equal(crossTenant.json.data.decision, "deny");

  // High-risk task creation is gated by policy.
  const goalRes = await postJson(`${server.url}/v1/goals`, baseGoal);
  assert.equal(goalRes.res.status, 201);
  const goalId = goalRes.json.data.goal.id as string;

  const denied = await postJson(`${server.url}/v1/goals/${goalId}/plans`, {
    rationale: "risky plan",
    tasks: [{ title: "risky", risk_level: "high" }],
  });
  assert.equal(denied.res.status, 409);
  assert.equal(denied.json.error.code, "APPROVAL_REQUIRED");
  assert.equal(denied.json.error.details.approval_action, "task.create");

  const approvalReq = await postJson(`${server.url}/v1/approvals`, {
    goal_id: goalId,
    reason: "risky task",
    action: "task.create",
    risk_level: "high",
  });
  assert.equal(approvalReq.res.status, 201);
  const decision = await postJson(`${server.url}/v1/approvals/${approvalReq.json.data.approval.id}/decision`, {
    decision: "approve",
    payload_hash: approvalReq.json.data.approval.payload_hash,
  });
  assert.equal(decision.res.status, 200);

  const allowed = await postJson(`${server.url}/v1/goals/${goalId}/plans`, {
    rationale: "risky plan",
    tasks: [{ title: "risky", risk_level: "high" }],
  });
  assert.equal(allowed.res.status, 201);
});
