/**
 * Outbox administration (C02, O-04): a dead-lettered event can be requeued by
 * an owner/admin. Tenant scope and RBAC are enforced.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { enqueueOutboxEvent, ph } from "@axyron/db";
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

test("owner can requeue a dead-lettered outbox event; tenant and role enforced", async (t) => {
  const server = await boot(t);

  // Bootstrap tenant/user/membership (owner).
  const goalRes = await postJson(`${server.url}/v1/goals`, {
    title: "Outbox admin goal",
    objective: "requeue",
    success_criteria: [{ id: "c1", type: "manual_attestation", description: "x", required: true }],
  });
  assert.equal(goalRes.res.status, 201);

  const seedEvent = async (id: string): Promise<void> => {
    await enqueueOutboxEvent(server.db, {
      id,
      tenantId: TENANT,
      eventType: "axyron.unknown.event.v1",
      producer: "outbox-admin-test",
      correlationId: `corr_${id}`,
      idempotencyKey: id,
      subjectType: "goal",
      subjectId: "goal_outbox_admin",
      payload: { id },
      availableAt: new Date(0).toISOString(),
    });
    await server.db.query(
      `UPDATE outbox_events SET status = 'dead_letter', attempts = 3, last_error = 'boom' WHERE id = ${ph(server.db.kind, 1)}`,
      [id],
    );
  };

  await seedEvent("evt_admin_1");
  const reprocess = await postJson(`${server.url}/v1/outbox/evt_admin_1/reprocess`, {});
  assert.equal(reprocess.res.status, 200);
  assert.equal(reprocess.json.data.outbox_event.status, "pending");
  assert.equal(reprocess.json.data.outbox_event.attempts, 0);

  // Already requeued: no longer requeueable.
  const again = await postJson(`${server.url}/v1/outbox/evt_admin_1/reprocess`, {});
  assert.equal(again.res.status, 404);

  // Cross-tenant is rejected by the tenant guard.
  await seedEvent("evt_admin_2");
  const cross = await postJson(
    `${server.url}/v1/outbox/evt_admin_2/reprocess`,
    {},
    authHeaders({ "x-tenant-id": "tenant_other" }),
  );
  assert.equal(cross.res.status, 403);

  // Viewer cannot requeue.
  await server.db.query(
    `UPDATE memberships SET role = ${ph(server.db.kind, 1)} WHERE tenant_id = ${ph(server.db.kind, 2)} AND user_id = ${ph(server.db.kind, 3)}`,
    ["viewer", TENANT, OWNER_USER],
  );
  const viewer = await postJson(`${server.url}/v1/outbox/evt_admin_2/reprocess`, {});
  assert.equal(viewer.res.status, 403);
});
