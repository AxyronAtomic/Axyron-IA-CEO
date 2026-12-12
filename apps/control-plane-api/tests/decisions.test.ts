/**
 * CEO Core decision registry (C02, E-02): application use cases record their
 * outcomes in the append-only `decisions` table.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { listDecisionsByTenant, updateGoalStatus } from "@axyron/db";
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

test("application flows record CEO decisions", async (t) => {
  const server = await boot(t);

  const goalRes = await postJson(`${server.url}/v1/goals`, {
    title: "Decision goal",
    objective: "record decisions",
    success_criteria: [{ id: "c1", type: "manual_attestation", description: "x", required: true }],
  });
  assert.equal(goalRes.res.status, 201);
  const goalId = goalRes.json.data.goal.id as string;

  const approvalReq = await postJson(`${server.url}/v1/approvals`, {
    goal_id: goalId,
    reason: "needs a decision",
    action: "payment.execute",
    risk_level: "high",
  });
  assert.equal(approvalReq.res.status, 201);
  const approvalId = approvalReq.json.data.approval.id as string;

  const decisionRes = await postJson(`${server.url}/v1/approvals/${approvalId}/decision`, {
    decision: "approve",
    payload_hash: approvalReq.json.data.approval.payload_hash,
  });
  assert.equal(decisionRes.res.status, 200);

  // Replan decision: seed a failed goal (the state machine has no API path back from completed).
  await updateGoalStatus(server.db, TENANT, goalId, "failed");
  const replan = await postJson(`${server.url}/v1/goals/${goalId}/replan`, { summary: "recover" });
  assert.equal(replan.res.status, 201, JSON.stringify(replan.json));

  const decisions = await listDecisionsByTenant(server.db, TENANT);
  const types = decisions.map((entry) => entry.decision_type);
  assert.ok(types.includes("approval_request"), `types=${types.join(",")}`);
  assert.ok(types.includes("approval_decision"));
  assert.ok(types.includes("goal_replan"));

  const replanDecision = decisions.find((entry) => entry.decision_type === "goal_replan");
  assert.equal(replanDecision?.goal_id, goalId);
  assert.equal(replanDecision?.actor_type, "human");
});
