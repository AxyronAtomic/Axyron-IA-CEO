/**
 * Outbox worker on PostgreSQL (C02).
 *
 * Runs the real worker against the real PG adapter when `AXYRON_TEST_PG_URL`
 * is set (CI provides a postgres:16 service); otherwise it skips cleanly.
 * The schema is reset before boot so runs are idempotent.
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  PgDb,
  createGoal,
  createPlan,
  createTask,
  createTenant,
  enqueueOutboxEvent,
  getGoalById,
  ph,
} from "@axyron/db";
import { startServer, type StartedApiServer } from "../src/main.ts";
import { startOutboxWorker, type OutboxWorkerOptions } from "../src/worker.ts";

const PG_URL = process.env["AXYRON_TEST_PG_URL"];
const OWNER_TOKEN = "example-owner-token";
const TENANT = "tenant_local_owner";

function makeConfig(url: string) {
  return {
    appEnv: "test",
    port: 0,
    logLevel: "error" as const,
    requestIdHeader: "x-request-id",
    authMode: "local-owner" as const,
    dbProfile: "local-pg" as const,
    sqlitePath: ":memory:",
    databaseUrl: url,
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

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** Starts the real worker with its poll loop parked in the injected sleep. */
async function startParkedWorker(t: test.TestContext, server: StartedApiServer) {
  const gate = deferred();
  const sleepStarted = deferred();
  const options: OutboxWorkerOptions = {
    db: server.db,
    tenantId: TENANT,
    now: () => new Date("2035-01-01T00:00:00Z"),
    sleep: () => {
      sleepStarted.resolve();
      return gate.promise;
    },
  };
  const handle = await startOutboxWorker(options);
  await sleepStarted.promise;
  t.after(async () => {
    await handle.stop();
  });
  return handle;
}

test("outbox worker dispatches task.evaluated on postgres", { skip: PG_URL ? false : "AXYRON_TEST_PG_URL not set" }, async (t) => {
  const url = PG_URL;
  assert.ok(url, "AXYRON_TEST_PG_URL must be set to run the PostgreSQL worker test");

  const admin = await PgDb.create({ connectionString: url });
  await admin.exec("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await admin.close();

  const server = await startServer({ port: 0, host: "127.0.0.1", config: makeConfig(url) });
  t.after(async () => {
    await server.close();
  });

  await createTenant(server.db, { id: TENANT, name: "PG worker tenant" });
  const goalId = "goal_pg_worker";
  const planId = "plan_pg_worker";
  const taskId = "task_pg_worker";
  await createGoal(server.db, {
    id: goalId,
    tenantId: TENANT,
    title: "PG worker goal",
    objective: "dispatch on postgres",
    status: "in_progress",
    successCriteria: [],
  });
  await createPlan(server.db, {
    id: planId,
    tenantId: TENANT,
    goalId,
    version: 1,
    status: "active",
    trigger: "initial",
    rationale: "PG worker plan",
    createdByType: "system",
    createdById: "pg-worker-test",
  });
  await createTask(server.db, {
    id: taskId,
    tenantId: TENANT,
    goalId,
    planId,
    title: "PG worker task",
    status: "failed",
    idempotencyKey: `task:${taskId}`,
  });


  const worker = await startParkedWorker(t, server);

  await enqueueOutboxEvent(server.db, {
    id: "evt_pg_worker",
    tenantId: TENANT,
    eventType: "axyron.task.evaluated.v1",
    producer: "pg-worker-test",
    correlationId: "corr_pg_worker",
    idempotencyKey: "evt_pg_worker",
    subjectType: "task",
    subjectId: taskId,
    payload: { goal_id: goalId, tenant_id: TENANT, to_status: "succeeded" },
    availableAt: new Date(0).toISOString(),
  });
  const result = await worker.dispatchOnce();
  assert.equal(result.claimed, 1);
  assert.equal(result.succeeded, 1);

  const goal = await getGoalById(server.db, TENANT, goalId);
  assert.equal(goal?.status, "failed");

  const outbox = await server.db.query<{ status: string }>(
    `SELECT status FROM outbox_events WHERE id = ${ph(server.db.kind, 1)}`,
    ["evt_pg_worker"],
  );
  assert.equal(outbox.rows[0]?.status, "published");
});
