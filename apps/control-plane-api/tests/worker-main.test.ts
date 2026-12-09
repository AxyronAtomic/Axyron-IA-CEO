/**
 * Entrypoint tests for the OODA worker (`worker-main.ts`).
 *
 * Everything runs against a real in-memory SQLite schema and the real worker.
 * No real timers: `sleep` is a gate released by `stop()`, so the poll loop stays
 * parked while each test drives `dispatchOnce()` deterministically.
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  createGoal,
  createPlan,
  createSqliteDb,
  createTask,
  createTenant,
  enqueueOutboxEvent,
  getGoalById,
  migrateDb,
  type AnyDb,
} from "@axyron/db";

import {
  DEFAULT_WORKER_POLL_INTERVAL_MS,
  WORKER_POLL_INTERVAL_ENV,
  resolvePollIntervalMs,
  runWorkerMain,
  type WorkerMainOverrides,
} from "../src/worker-main.ts";
import type { OutboxWorkerLogEntry } from "../src/worker.ts";

const TENANT = "tenant_worker_main";
const GOAL = "goal_worker_main";
const PLAN = "plan_worker_main";
const TASK = "task_worker_main";
const EVENT = "evt_worker_main_task_evaluated";

/** Minimal env: local in-memory SQLite, quiet logs. */
const WORKER_ENV: NodeJS.ProcessEnv = {
  DB_PROFILE: "local-sqlite",
  SQLITE_PATH: ":memory:",
  LOG_LEVEL: "error",
};

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

async function memoryDb(t: test.TestContext): Promise<AnyDb> {
  const db = await createSqliteDb({ path: ":memory:" });
  await migrateDb(db);
  t.after(async () => {
    await db.close();
  });
  return db;
}

/** Starts the entrypoint with a sleep gate and waits until its first poll slept. */
async function startGated(
  t: test.TestContext,
  db: AnyDb,
  overrides: Omit<WorkerMainOverrides, "db" | "sleep"> = {},
): Promise<{ handle: Awaited<ReturnType<typeof runWorkerMain>>; logs: OutboxWorkerLogEntry[]; sleepStarted: Promise<void> }> {
  const gate = deferred();
  const sleepStarted = deferred();
  const logs: OutboxWorkerLogEntry[] = [];
  const handle = await runWorkerMain(WORKER_ENV, {
    db,
    ...overrides,
    logger: (entry) => logs.push(entry),
    sleep: () => {
      sleepStarted.resolve();
      return gate.promise;
    },
  });
  t.after(async () => {
    await handle.stop();
  });
  await sleepStarted.promise;
  return { handle, logs, sleepStarted: sleepStarted.promise };
}

test("runWorkerMain arranca con db inyectada y stop() es idempotente", async (t) => {
  const db = await memoryDb(t);
  const { handle } = await startGated(t, db);

  await handle.ready;
  await handle.stop();
  await handle.stop();

  // Caller-owned DB: the entrypoint must not close it.
  const res = await db.query<{ n: number }>("SELECT 1 AS n");
  assert.equal(res.rows[0]?.n, 1);
});

test("runWorkerMain procesa un evento real del outbox delegando en startOutboxWorker", async (t) => {
  const db = await memoryDb(t);
  await createTenant(db, { id: TENANT, name: "worker-main test tenant" });
  await createGoal(db, {
    id: GOAL,
    tenantId: TENANT,
    title: "Worker main goal",
    objective: "Exercise worker-main end to end",
    status: "in_progress",
    successCriteria: [],
  });
  await createPlan(db, {
    id: PLAN,
    tenantId: TENANT,
    goalId: GOAL,
    version: 1,
    status: "active",
    trigger: "initial",
    rationale: "Worker main test plan",
    createdByType: "system",
    createdById: "system-ooda-loop",
  });
  await createTask(db, {
    id: TASK,
    tenantId: TENANT,
    goalId: GOAL,
    planId: PLAN,
    title: "Worker main task",
    status: "failed",
    idempotencyKey: `task:${TASK}`,
  });

  const { handle, logs } = await startGated(t, db);

  await enqueueOutboxEvent(db, {
    id: EVENT,
    tenantId: TENANT,
    eventType: "axyron.task.evaluated.v1",
    producer: "worker-main-test",
    correlationId: `corr_${EVENT}`,
    idempotencyKey: EVENT,
    subjectType: "goal",
    subjectId: GOAL,
    payload: { goal_id: GOAL, tenant_id: TENANT, to_status: "succeeded" },
    availableAt: new Date(0).toISOString(),
  });

  const result = await handle.dispatchOnce();
  assert.deepEqual(result, { claimed: 1, succeeded: 1, failed: 0, deadLettered: 0, skippedIdempotent: 0 });
  // The only task is failed => the goal evaluation fails the goal for real.
  assert.equal((await getGoalById(db, TENANT, GOAL))?.status, "failed");
  assert.ok(
    logs.some((entry) => entry.event_type === "axyron.task.evaluated.v1" && entry.outcome === "done"),
    "expected a done log entry for the dispatched task event",
  );
});

test("runWorkerMain rechaza una config inválida sin colgar ni abrir la DB", async () => {
  await assert.rejects(() => runWorkerMain({ PORT: "not-a-port" }), /Invalid integer for PORT/);
  await assert.rejects(
    () => runWorkerMain({ [WORKER_POLL_INTERVAL_ENV]: "-5" }),
    new RegExp(`Invalid integer for ${WORKER_POLL_INTERVAL_ENV}`),
  );
  await assert.rejects(
    () => runWorkerMain({ [WORKER_POLL_INTERVAL_ENV]: "1.5" }),
    new RegExp(`Invalid integer for ${WORKER_POLL_INTERVAL_ENV}`),
  );
});

test("los handlers SIGINT/SIGTERM se instalan solo bajo petición y se retiran al parar", async (t) => {
  const db = await memoryDb(t);
  const beforeInt = process.listenerCount("SIGINT");
  const beforeTerm = process.listenerCount("SIGTERM");

  const { handle } = await startGated(t, db, { installSignalHandlers: true });
  assert.equal(process.listenerCount("SIGINT"), beforeInt + 1);
  assert.equal(process.listenerCount("SIGTERM"), beforeTerm + 1);

  await handle.stop();
  assert.equal(process.listenerCount("SIGINT"), beforeInt);
  assert.equal(process.listenerCount("SIGTERM"), beforeTerm);
});

test("resolvePollIntervalMs usa 1000 por defecto y valida el entorno", () => {
  assert.equal(resolvePollIntervalMs({}), DEFAULT_WORKER_POLL_INTERVAL_MS);
  assert.equal(resolvePollIntervalMs({ [WORKER_POLL_INTERVAL_ENV]: "" }), DEFAULT_WORKER_POLL_INTERVAL_MS);
  assert.equal(resolvePollIntervalMs({ [WORKER_POLL_INTERVAL_ENV]: "250" }), 250);
  assert.equal(resolvePollIntervalMs({ [WORKER_POLL_INTERVAL_ENV]: "0" }), 0);
  assert.throws(
    () => resolvePollIntervalMs({ [WORKER_POLL_INTERVAL_ENV]: "abc" }),
    new RegExp(`Invalid integer for ${WORKER_POLL_INTERVAL_ENV}`),
  );
});
