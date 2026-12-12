/**
 * RBAC (C02): role comes from the active membership of the authenticated user.
 * viewers are read-only, operators cannot decide approvals or replan, owners can.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { ph } from "@axyron/db";
import { startServer, type StartedApiServer } from "../src/main.ts";

const OWNER_TOKEN = "example-owner-token";
const TENANT = "tenant_local_owner";
const OWNER_USER = "user_local_owner";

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
      userId: OWNER_USER,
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

async function setRole(server: StartedApiServer, role: string): Promise<void> {
  await server.db.query(
    `UPDATE memberships SET role = ${ph(server.db.kind, 1)} WHERE tenant_id = ${ph(server.db.kind, 2)} AND user_id = ${ph(server.db.kind, 3)}`,
    [role, TENANT, OWNER_USER],
  );
}

const goalBody = {
  title: "RBAC goal",
  objective: "rbac",
  success_criteria: [{ id: "c1", type: "manual_attestation", description: "x", required: true }],
};

test("rbac: viewer read-only, operator cannot decide approvals/replan, owner can", async (t) => {
  const server = await boot(t);

  // First mutation bootstraps tenant/user/membership (owner).
  const created = await postJson(`${server.url}/v1/goals`, goalBody);
  assert.equal(created.res.status, 201);
  const goalId = created.json.data.goal.id as string;

  await setRole(server, "viewer");
  const viewerPost = await postJson(`${server.url}/v1/goals`, { ...goalBody, title: "viewer goal" });
  assert.equal(viewerPost.res.status, 403);
  const viewerRead = await fetch(`${server.url}/v1/goals`, { headers: authHeaders() });
  assert.equal(viewerRead.status, 200);

  await setRole(server, "operator");
  const operatorPost = await postJson(`${server.url}/v1/goals`, { ...goalBody, title: "operator goal" });
  assert.equal(operatorPost.res.status, 201);

  const approvalReq = await postJson(`${server.url}/v1/approvals`, {
    goal_id: goalId,
    reason: "rbac check",
    action: "payment.execute",
    risk_level: "high",
  });
  assert.equal(approvalReq.res.status, 201);
  const approvalId = approvalReq.json.data.approval.id as string;
  const hash = approvalReq.json.data.approval.payload_hash as string;

  const operatorDecision = await postJson(`${server.url}/v1/approvals/${approvalId}/decision`, {
    decision: "approve",
    payload_hash: hash,
  });
  assert.equal(operatorDecision.res.status, 403);

  const operatorReplan = await postJson(`${server.url}/v1/goals/${goalId}/replan`, {});
  assert.equal(operatorReplan.res.status, 403);

  await setRole(server, "owner");
  const ownerDecision = await postJson(`${server.url}/v1/approvals/${approvalId}/decision`, {
    decision: "approve",
    payload_hash: hash,
  });
  assert.equal(ownerDecision.res.status, 200);
  assert.equal(ownerDecision.json.data.approval.status, "approved");
});
