/**
 * Outbox worker tests (C02): real handlers over a real SQLite schema booted by
 * the control-plane server. No LLM, no external providers, no simulated store:
 * events are claimed from `outbox_events` and the application use cases mutate
 * `goals` / append `decisions` for real.
 *
 * Determinism: the worker clock is a mutable fixed instant and `sleep` is a
 * gate we release on stop, so the poll loop never races the manual
 * `dispatchOnce()` calls and no real timer is involved.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { startServer, type StartedApiServer } from "../src/main.ts";
import {
  expireApprovals,
  startOutboxWorker,
  type OutboxWorkerLogEntry,
  type OutboxWorkerOptions,
} from "../src/worker.ts";
import {
  createGoal,
  createPlan,
  createTask,
  createTenant,
  enqueueOutboxEvent,
  getApprovalRequestById,
  getGoalById,
  getWorker,
  insertApprovalRequest,
  listApprovalDecisionsByRequest,
  listDecisionsByTenant,
  ph,
} from "@axyron/db";
import type { GoalStatus, TaskStatus } from "@axyron/domain";
import type { DispatchResult } from "@axyron/queue";

const OWNER_TOKEN = "example-owner-token";
const TENANT = "tenant_local_owner";
/** Far enough in the future that rows enqueued with the real clock are due. */
const FIXED_NOW = new Date("2035-01-01T00:00:00.000Z");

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

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

interface RunningWorker {
  dispatchOnce: () => Promise<DispatchResult>;
  stop: () => Promise<void>;
  logs: OutboxWorkerLogEntry[];
  advance: (ms: number) => void;
}

/**
 * Starts the real worker but keeps its poll loop parked in the injected sleep
 * until `stop()`, so tests drive dispatch deterministically.
 */
async function startTestWorker(
  t: test.TestContext,
  server: StartedApiServer,
  extra: Partial<OutboxWorkerOptions> = {},
): Promise<RunningWorker> {
  const gate = deferred();
  const sleepStarted = deferred();
  const logs: OutboxWorkerLogEntry[] = [];
  let currentNow = new Date(FIXED_NOW);

  const options: OutboxWorkerOptions = {
    db: server.db,
    tenantId: TENANT,
    now: () => currentNow,
    sleep: () => {
      sleepStarted.resolve();
      return gate.promise;
    },
    logger: (entry) => logs.push(entry),
    ...extra,
  };

  const handle = await startOutboxWorker(options);
  // The loop runs one dispatch before sleeping; wait for it so the empty
  // outbox is claimed before the test seeds anything.
  await sleepStarted.promise;
  t.after(async () => {
    await handle.stop();
  });

  return {
    dispatchOnce: () => handle.dispatchOnce(),
    stop: () => handle.stop(),
    logs,
    advance: (ms: number) => {
      currentNow = new Date(currentNow.getTime() + ms);
    },
  };
}

let seedCounter = 0;

interface SeededGoal {
  goalId: string;
  planId: string;
  taskId: string;
}

/** Seeds a goal + active plan + one task directly through the real repos. */
async function seedGoalWithTask(
  server: StartedApiServer,
  input: { goalStatus: GoalStatus; taskStatus: TaskStatus },
): Promise<SeededGoal> {
  const db = server.db;
  await createTenant(db, { id: TENANT, name: "Outbox worker test tenant" });

  const suffix = ++seedCounter;
  const goalId = `goal_worker_${suffix}`;
  const planId = `plan_worker_${suffix}`;
  const taskId = `task_worker_${suffix}`;

  await createGoal(db, {
    id: goalId,
    tenantId: TENANT,
    title: `Worker goal ${suffix}`,
    objective: "Exercise the outbox-backed OODA loop",
    status: input.goalStatus,
    successCriteria: [],
  });
  await createPlan(db, {
    id: planId,
    tenantId: TENANT,
    goalId,
    version: 1,
    status: "active",
    trigger: "initial",
    rationale: "Worker test plan",
    createdByType: "system",
    createdById: "system-ooda-loop",
  });
  await createTask(db, {
    id: taskId,
    tenantId: TENANT,
    goalId,
    planId,
    title: "Worker test task",
    status: input.taskStatus,
    idempotencyKey: `task:${taskId}`,
  });

  return { goalId, planId, taskId };
}

async function enqueueEvent(
  server: StartedApiServer,
  input: { id: string; eventType: string; payload: Record<string, unknown> },
): Promise<void> {
  await enqueueOutboxEvent(server.db, {
    id: input.id,
    tenantId: TENANT,
    eventType: input.eventType,
    producer: "outbox-worker-test",
    correlationId: `corr_${input.id}`,
    idempotencyKey: input.id,
    subjectType: "goal",
    subjectId: typeof input.payload["goal_id"] === "string" ? input.payload["goal_id"] : "goal_unknown",
    payload: input.payload,
    // Epoch keeps every seeded event claimable regardless of the injected clock.
    availableAt: new Date(0).toISOString(),
  });
}

async function outboxRow(
  server: StartedApiServer,
  id: string,
): Promise<{ status: string; attempts: number; last_error: string | null } | null> {
  const res = await server.db.query<{ status: string; attempts: number; last_error: string | null }>(
    `SELECT status, attempts, last_error FROM outbox_events WHERE id = ${ph(server.db.kind, 1)}`,
    [id],
  );
  return res.rows[0] ?? null;
}

test("task.evaluated runs the real goal evaluation and the goal event records a replan recommendation", async (t) => {
  const server = await boot(t);
  const seeded = await seedGoalWithTask(server, { goalStatus: "in_progress", taskStatus: "failed" });
  const worker = await startTestWorker(t, server);

  await enqueueEvent(server, {
    id: "evt_task_evaluated",
    eventType: "axyron.task.evaluated.v1",
    payload: { goal_id: seeded.goalId, tenant_id: TENANT, to_status: "succeeded" },
  });

  const first = await worker.dispatchOnce();
  assert.deepEqual(first, { claimed: 1, succeeded: 1, failed: 0, deadLettered: 0, skippedIdempotent: 0 });
  assert.equal((await outboxRow(server, "evt_task_evaluated"))?.status, "published");
  // Aggregation: the only task is failed => the goal fails.
  assert.equal((await getGoalById(server.db, TENANT, seeded.goalId))?.status, "failed");
  assert.ok(
    worker.logs.some((entry) => entry.event_type === "axyron.task.evaluated.v1" && entry.outcome === "done"),
    "expected a done log entry for the dispatched task event",
  );

  // evaluateGoal appended axyron.goal.evaluated.v1; dispatching it must only
  // record a recommendation, never change the goal state.
  const second = await worker.dispatchOnce();
  assert.equal(second.claimed, 1);
  assert.equal(second.succeeded, 1);

  const decisions = await listDecisionsByTenant(server.db, TENANT);
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0]?.decision_type, "replan_recommendation");
  assert.equal(decisions[0]?.goal_id, seeded.goalId);
  assert.equal(decisions[0]?.actor_id, "system-ooda-loop");
  assert.equal(decisions[0]?.output["to_status"], "failed");
  assert.equal((await getGoalById(server.db, TENANT, seeded.goalId))?.status, "failed");

  await worker.stop();
});

test("task.evaluated is skipped (not failed) when the goal still requires evidence", async (t) => {
  const server = await boot(t);
  const seeded = await seedGoalWithTask(server, { goalStatus: "in_progress", taskStatus: "pending" });
  const worker = await startTestWorker(t, server);

  await enqueueEvent(server, {
    id: "evt_task_evidence_required",
    eventType: "axyron.task.evaluated.v1",
    payload: { goal_id: seeded.goalId, tenant_id: TENANT, to_status: "succeeded" },
  });

  const result = await worker.dispatchOnce();
  assert.equal(result.claimed, 1);
  assert.equal(result.succeeded, 1);
  assert.equal(result.failed, 0);
  assert.equal(result.deadLettered, 0);

  // Acknowledged (published) but the goal is untouched: the evaluation
  // transaction rolled back when EVIDENCE_REQUIRED was raised.
  assert.equal((await outboxRow(server, "evt_task_evidence_required"))?.status, "published");
  assert.equal((await getGoalById(server.db, TENANT, seeded.goalId))?.status, "in_progress");

  const skipped = worker.logs.find((entry) => entry.outcome === "skipped");
  assert.ok(skipped, "expected a skipped log entry");
  assert.match(skipped.detail ?? "", /terminal success/);

  const goalEvents = await server.db.query<{ id: string }>(
    `SELECT id FROM outbox_events WHERE event_type = ${ph(server.db.kind, 1)}`,
    ["axyron.goal.evaluated.v1"],
  );
  assert.equal(goalEvents.rows.length, 0, "no goal.evaluated event should be appended on skip");

  await worker.stop();
});

test("task.evaluated with a non-terminal to_status is acknowledged without evaluating the goal", async (t) => {
  const server = await boot(t);
  const seeded = await seedGoalWithTask(server, { goalStatus: "in_progress", taskStatus: "failed" });
  const worker = await startTestWorker(t, server);

  await enqueueEvent(server, {
    id: "evt_task_running",
    eventType: "axyron.task.evaluated.v1",
    payload: { goal_id: seeded.goalId, tenant_id: TENANT, to_status: "running" },
  });

  const result = await worker.dispatchOnce();
  assert.equal(result.succeeded, 1);
  assert.equal((await outboxRow(server, "evt_task_running"))?.status, "published");
  assert.equal((await getGoalById(server.db, TENANT, seeded.goalId))?.status, "in_progress");
  assert.ok(
    worker.logs.some((entry) => entry.outcome === "done" && /running/.test(entry.detail ?? "")),
    "expected a done log entry mentioning the non-terminal status",
  );

  await worker.stop();
});

test("events without a handler are retried and eventually dead-lettered", async (t) => {
  const server = await boot(t);
  await createTenant(server.db, { id: TENANT, name: "Outbox worker test tenant" });
  const worker = await startTestWorker(t, server);

  await enqueueEvent(server, {
    id: "evt_unknown",
    eventType: "axyron.unknown.event.v1",
    payload: { tenant_id: TENANT },
  });

  const first = await worker.dispatchOnce();
  assert.equal(first.claimed, 1);
  assert.equal(first.failed, 1);
  assert.equal(first.deadLettered, 0);
  const afterFirst = await outboxRow(server, "evt_unknown");
  assert.equal(afterFirst?.status, "failed");
  assert.equal(afterFirst?.attempts, 1);
  assert.match(afterFirst?.last_error ?? "", /No job handler registered/);

  worker.advance(60_000);
  const second = await worker.dispatchOnce();
  assert.equal(second.failed, 1);
  assert.equal((await outboxRow(server, "evt_unknown"))?.attempts, 2);

  worker.advance(60_000);
  const third = await worker.dispatchOnce();
  assert.equal(third.deadLettered, 1);
  const afterThird = await outboxRow(server, "evt_unknown");
  assert.equal(afterThird?.status, "dead_letter");
  assert.equal(afterThird?.attempts, 3);

  assert.equal(worker.logs.filter((entry) => entry.outcome === "failed").length, 3);
  await worker.stop();
});

// ---------------------------------------------------------------------------
// Approval expiry sweep
// ---------------------------------------------------------------------------

let approvalCounter = 0;

/** Inserts a pending approval directly through the real repo. */
async function seedApproval(
  server: StartedApiServer,
  input: { expiresAt: string | null },
): Promise<string> {
  const id = `approval_worker_${++approvalCounter}`;
  await insertApprovalRequest(server.db, {
    id,
    tenantId: TENANT,
    subjectType: "goal",
    subjectId: `goal_${id}`,
    actionType: "payment.execute",
    payloadHash: `sha256:${id}`,
    payload: { id },
    riskLevel: "high",
    requestedBy: "user_local_owner",
    expiresAt: input.expiresAt,
  });
  return id;
}

test("expireApprovals expires only overdue pending approvals and is idempotent", async (t) => {
  const server = await boot(t);
  await createTenant(server.db, { id: TENANT, name: "Outbox worker test tenant" });

  const overdueId = await seedApproval(server, { expiresAt: "2000-01-01T00:00:00.000Z" });
  const futureId = await seedApproval(server, { expiresAt: "2099-01-01T00:00:00.000Z" });

  const first = await expireApprovals({ db: server.db, tenantId: TENANT, now: () => FIXED_NOW });
  assert.deepEqual(first, { checked: 2, expired: 1 });

  const overdue = await getApprovalRequestById(server.db, TENANT, overdueId);
  assert.equal(overdue?.status, "expired");
  const future = await getApprovalRequestById(server.db, TENANT, futureId);
  assert.equal(future?.status, "pending");

  const decisions = await listApprovalDecisionsByRequest(server.db, {
    tenantId: TENANT,
    approvalRequestId: overdueId,
  });
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0]?.decision, "reject");
  assert.equal(decisions[0]?.reason, "expired");

  // Idempotent: the expired request is no longer pending.
  const second = await expireApprovals({ db: server.db, tenantId: TENANT, now: () => FIXED_NOW });
  assert.deepEqual(second, { checked: 1, expired: 0 });
});

test("expiry_sweep outbox event runs expireApprovals through the worker", async (t) => {
  const server = await boot(t);
  await createTenant(server.db, { id: TENANT, name: "Outbox worker test tenant" });
  const worker = await startTestWorker(t, server);

  const overdueId = await seedApproval(server, { expiresAt: "2000-01-01T00:00:00.000Z" });
  await enqueueEvent(server, {
    id: "evt_expiry_sweep",
    eventType: "axyron.approval.expiry_sweep.v1",
    payload: { tenant_id: TENANT },
  });

  const result = await worker.dispatchOnce();
  assert.equal(result.claimed, 1);
  assert.equal(result.succeeded, 1);
  assert.equal((await outboxRow(server, "evt_expiry_sweep"))?.status, "published");
  assert.equal((await getApprovalRequestById(server.db, TENANT, overdueId))?.status, "expired");
  assert.ok(worker.logs.some((entry) => entry.event_type === "axyron.approval.expiry_sweep.v1" && entry.outcome === "done"));
});


test("dead-lettered event does not block replanning the failed goal", async (t) => {
  const server = await boot(t);
  const seeded = await seedGoalWithTask(server, { goalStatus: "failed", taskStatus: "failed" });
  const worker = await startTestWorker(t, server);

  await enqueueEvent(server, {
    id: "evt_dlq_then_replan",
    eventType: "axyron.unknown.event.v1",
    payload: { tenant_id: TENANT },
  });

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const r = await worker.dispatchOnce();
    assert.equal(r.claimed, 1);
    worker.advance(60_000);
  }
  const row = await outboxRow(server, "evt_dlq_then_replan");
  assert.equal(row?.status, "dead_letter");
  assert.equal(row?.attempts, 3);

  // Recovery path: a dead-lettered event must not block replanning the goal.
  const replan = await fetch(`${server.url}/v1/goals/${seeded.goalId}/replan`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${OWNER_TOKEN}`,
      "x-tenant-id": TENANT,
    },
    body: JSON.stringify({ summary: "recover after dead letter" }),
  });
  assert.equal(replan.status, 201);
  const body = (await replan.json()) as any;
  assert.equal(body.data.goal.status, "planned");
  assert.equal(body.data.plan.version, 2);

  await worker.stop();
});


test("periodic OODA tick evaluates active goals", async (t) => {
  const server = await boot(t);
  const seeded = await seedGoalWithTask(server, { goalStatus: "in_progress", taskStatus: "succeeded" });
  const worker = await startTestWorker(t, server, { oodaIntervalMs: 1000 });

  await worker.dispatchOnce();

  const goal = await getGoalById(server.db, TENANT, seeded.goalId);
  assert.equal(goal?.status, "completed");
  assert.ok(
    worker.logs.some((entry) => entry.event_type === "axyron.ooda.tick.v1" && entry.outcome === "done"),
    "OODA tick must log the evaluated decision",
  );
  await worker.stop();
});


test("worker registers in the registry, heartbeats on the sweep and marks stopped", async (t) => {
  const server = await boot(t);
  await createTenant(server.db, { id: TENANT, name: "Outbox worker test tenant" });
  const worker = await startTestWorker(t, server, { sweepIntervalMs: 1000, workerId: "worker_registry_test" });

  assert.equal((await getWorker(server.db, TENANT, "worker_registry_test"))?.status, "healthy");

  await worker.dispatchOnce();
  assert.equal((await getWorker(server.db, TENANT, "worker_registry_test"))?.status, "healthy");

  await worker.stop();
  assert.equal((await getWorker(server.db, TENANT, "worker_registry_test"))?.status, "stopped");
});
