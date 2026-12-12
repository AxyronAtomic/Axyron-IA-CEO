/**
 * Idempotency (C02, I-01/I-02): task creation by `idempotency_key` and
 * Idempotency-Key replay on outbox reprocess.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { enqueueOutboxEvent, ph } from "@axyron/db";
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

async function getJson(url: string, headers: Record<string, string> = authHeaders()) {
  const res = await fetch(url, { headers });
  const json = (await res.json()) as any;
  return { res, json };
}

test("task creation by idempotency_key replays the existing task", async (t) => {
  const server = await boot(t);

  const goalRes = await postJson(`${server.url}/v1/goals`, {
    title: "Idem goal",
    objective: "idem",
    success_criteria: [{ id: "c1", type: "manual_attestation", description: "x", required: true }],
  });
  assert.equal(goalRes.res.status, 201);
  const goalId = goalRes.json.data.goal.id as string;

  const planRes = await postJson(`${server.url}/v1/goals/${goalId}/plans`, { rationale: "p", tasks: [] });
  assert.equal(planRes.res.status, 201);
  const planId = planRes.json.data.plan.id as string;

  const body = { title: "idempotent task", idempotency_key: "task-idem-1" };
  const first = await postJson(`${server.url}/v1/plans/${planId}/tasks`, body);
  assert.equal(first.res.status, 201);
  const second = await postJson(`${server.url}/v1/plans/${planId}/tasks`, body);
  assert.equal(second.res.status, 200);
  assert.equal(second.json.data.task.id, first.json.data.task.id);

  const goal = await getJson(`${server.url}/v1/goals/${goalId}`);
  assert.equal(goal.json.data.tasks.length, 1, "no duplicate task must be created");
});

test("outbox reprocess replays the stored response for the same Idempotency-Key", async (t) => {
  const server = await boot(t);

  // Bootstrap tenant/membership.
  const goalRes = await postJson(`${server.url}/v1/goals`, {
    title: "Outbox idem goal",
    objective: "idem",
    success_criteria: [{ id: "c1", type: "manual_attestation", description: "x", required: true }],
  });
  assert.equal(goalRes.res.status, 201);

  const eventId = "evt_idem_reprocess";
  await enqueueOutboxEvent(server.db, {
    id: eventId,
    tenantId: TENANT,
    eventType: "axyron.unknown.event.v1",
    producer: "idem-test",
    correlationId: "corr_idem",
    idempotencyKey: eventId,
    subjectType: "goal",
    subjectId: "goal_idem",
    payload: {},
    availableAt: new Date(0).toISOString(),
  });
  await server.db.query(
    `UPDATE outbox_events SET status = 'dead_letter', attempts = 3 WHERE id = ${ph(server.db.kind, 1)}`,
    [eventId],
  );

  const headers = authHeaders({ "idempotency-key": "reprocess-1" });
  const first = await postJson(`${server.url}/v1/outbox/${eventId}/reprocess`, {}, headers);
  assert.equal(first.res.status, 200);
  assert.equal(first.json.data.outbox_event.status, "pending");

  // Replay: the event is no longer requeueable, but the stored response is returned.
  const second = await postJson(`${server.url}/v1/outbox/${eventId}/reprocess`, {}, headers);
  assert.equal(second.res.status, 200);
  assert.equal(second.json.data.outbox_event.status, "pending");
});
