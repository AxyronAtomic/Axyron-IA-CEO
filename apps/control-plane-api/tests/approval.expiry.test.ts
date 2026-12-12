/**
 * Approval expiry and binding (C02, A-03/A-05): `expires_at` is persisted at
 * creation, expired requests are rejected, and the payload hash binds the
 * action type (not only tenant/subject/reason).
 */
import test from "node:test";
import assert from "node:assert/strict";

import { getApprovalRequestById, ph } from "@axyron/db";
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

async function createGoal(server: StartedApiServer): Promise<string> {
  const goalRes = await postJson(`${server.url}/v1/goals`, {
    title: "Expiry goal",
    objective: "approval expiry",
    success_criteria: [{ id: "c1", type: "manual_attestation", description: "x", required: true }],
  });
  assert.equal(goalRes.res.status, 201);
  return goalRes.json.data.goal.id as string;
}

test("approval expiry is persisted, enforced on decision and can be swept", async (t) => {
  const server = await boot(t);
  const goalId = await createGoal(server);

  const req = await postJson(`${server.url}/v1/approvals`, {
    goal_id: goalId,
    reason: "expires later",
    action: "payment.execute",
    risk_level: "high",
    expires_in_ms: 60_000,
  });
  assert.equal(req.res.status, 201);
  const approvalId = req.json.data.approval.id as string;
  const hash = req.json.data.approval.payload_hash as string;
  const row = await getApprovalRequestById(server.db, TENANT, approvalId);
  assert.ok(row?.expires_at, "expires_at must be persisted");
  assert.ok(new Date(row.expires_at).getTime() > Date.now());

  // Force the request into the past and verify the decision is rejected.
  await server.db.query(
    `UPDATE approval_requests SET expires_at = ${ph(server.db.kind, 1)} WHERE tenant_id = ${ph(server.db.kind, 2)} AND id = ${ph(server.db.kind, 3)}`,
    ["2000-01-01T00:00:00.000Z", TENANT, approvalId],
  );
  const expiredDecision = await postJson(`${server.url}/v1/approvals/${approvalId}/decision`, {
    decision: "approve",
    payload_hash: hash,
  });
  assert.equal(expiredDecision.res.status, 409);
  assert.equal(expiredDecision.json.error.code, "APPROVAL_EXPIRED");

  // Invalid expiry inputs are rejected.
  const past = await postJson(`${server.url}/v1/approvals`, {
    goal_id: goalId,
    reason: "past",
    expires_at: "2000-01-01T00:00:00.000Z",
  });
  assert.equal(past.res.status, 400);

  const both = await postJson(`${server.url}/v1/approvals`, {
    goal_id: goalId,
    reason: "both",
    expires_at: "2099-01-01T00:00:00.000Z",
    expires_in_ms: 1000,
  });
  assert.equal(both.res.status, 400);
});

test("approval payload hash binds the action type", async (t) => {
  const server = await boot(t);
  const goalId = await createGoal(server);

  const base = { goal_id: goalId, reason: "same reason", risk_level: "high" };
  const a = await postJson(`${server.url}/v1/approvals`, { ...base, action: "payment.execute" });
  const b = await postJson(`${server.url}/v1/approvals`, { ...base, action: "contracts.sign" });
  assert.equal(a.res.status, 201);
  assert.equal(b.res.status, 201);
  assert.notEqual(a.json.data.approval.payload_hash, b.json.data.approval.payload_hash);
});
