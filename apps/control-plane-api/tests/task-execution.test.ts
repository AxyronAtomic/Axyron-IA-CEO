/**
 * Task execution lifecycle (C02, T-05): lease, attempt report, retry and
 * cancel over the real HTTP API and SQLite schema.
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

async function setupTask(server: StartedApiServer): Promise<{ goalId: string; planId: string; taskId: string }> {
  const goalRes = await postJson(`${server.url}/v1/goals`, {
    title: "Execution goal",
    objective: "task execution",
    success_criteria: [{ id: "c1", type: "manual_attestation", description: "x", required: true }],
  });
  assert.equal(goalRes.res.status, 201);
  const goalId = goalRes.json.data.goal.id as string;
  const planRes = await postJson(`${server.url}/v1/goals/${goalId}/plans`, {
    rationale: "p",
    tasks: [{ title: "t1" }],
  });
  assert.equal(planRes.res.status, 201);
  return {
    goalId,
    planId: planRes.json.data.plan.id as string,
    taskId: planRes.json.data.tasks[0].id as string,
  };
}

async function queueTask(server: StartedApiServer, taskId: string): Promise<void> {
  for (const to_status of ["ready", "queued"]) {
    const r = await postJson(`${server.url}/v1/tasks/${taskId}/transition`, { to_status });
    assert.equal(r.res.status, 200, `transition ${to_status}: ${JSON.stringify(r.json)}`);
  }
}

test("task execution: lease, report success, retry after failure and cancel", async (t) => {
  const server = await boot(t);
  const { planId, taskId } = await setupTask(server);

  // Cannot lease a pending task.
  const earlyLease = await postJson(`${server.url}/v1/tasks/${taskId}/lease`, { worker_id: "w1" });
  assert.equal(earlyLease.res.status, 409);
  assert.equal(earlyLease.json.error.code, "INVALID_STATE_TRANSITION");

  await queueTask(server, taskId);
  const lease = await postJson(`${server.url}/v1/tasks/${taskId}/lease`, { worker_id: "w1", lease_ms: 1000 });
  assert.equal(lease.res.status, 200);
  assert.equal(lease.json.data.task.status, "leased");
  assert.match(lease.json.data.lease.lease_id, /^lease_/);

  const report = await postJson(`${server.url}/v1/tasks/${taskId}/report`, {
    status: "succeeded",
    output: { result: "ok" },
  });
  assert.equal(report.res.status, 200);
  assert.equal(report.json.data.task.status, "succeeded");
  assert.equal(report.json.data.attempt.status, "succeeded");
  assert.equal(report.json.data.attempt.attempt_no, 1);
  assert.equal(report.json.data.attempt.worker_id, "w1");

  // A failed task can be retried until max_attempts.
  const failedTaskRes = await postJson(`${server.url}/v1/plans/${planId}/tasks`, { title: "failing task" });
  assert.equal(failedTaskRes.res.status, 201);
  const failedTaskId = failedTaskRes.json.data.task.id as string;
  await queueTask(server, failedTaskId);

  const failedLease = await postJson(`${server.url}/v1/tasks/${failedTaskId}/lease`, { worker_id: "w1" });
  assert.equal(failedLease.res.status, 200);
  const failedReport = await postJson(`${server.url}/v1/tasks/${failedTaskId}/report`, {
    status: "failed",
    error_code: "BOOM",
    error_text: "handler failed",
  });
  assert.equal(failedReport.res.status, 200);
  assert.equal(failedReport.json.data.task.status, "failed");

  const retry = await postJson(`${server.url}/v1/tasks/${failedTaskId}/retry`, {});
  assert.equal(retry.res.status, 200, JSON.stringify(retry.json));
  assert.equal(retry.json.data.task.status, "ready");

  // Cancellation is terminal.
  const cancelTaskRes = await postJson(`${server.url}/v1/plans/${planId}/tasks`, { title: "cancel me" });
  const cancelTaskId = cancelTaskRes.json.data.task.id as string;
  const cancel = await postJson(`${server.url}/v1/tasks/${cancelTaskId}/cancel`, {});
  assert.equal(cancel.res.status, 200);
  assert.equal(cancel.json.data.task.status, "cancelled");
  const cancelAgain = await postJson(`${server.url}/v1/tasks/${cancelTaskId}/cancel`, {});
  assert.equal(cancelAgain.res.status, 409);
});

test("task retry is rejected after max_attempts", async (t) => {
  const server = await boot(t);
  const { taskId } = await setupTask(server);

  for (let n = 1; n <= 3; n += 1) {
    await queueTask(server, taskId);
    const lease = await postJson(`${server.url}/v1/tasks/${taskId}/lease`, { worker_id: "w1" });
    assert.equal(lease.res.status, 200, JSON.stringify(lease.json));
    const report = await postJson(`${server.url}/v1/tasks/${taskId}/report`, {
      status: "failed",
    });
    assert.equal(report.res.status, 200);
    if (n < 3) {
      const retry = await postJson(`${server.url}/v1/tasks/${taskId}/retry`, {});
      assert.equal(retry.res.status, 200);
    }
  }

  const exhausted = await postJson(`${server.url}/v1/tasks/${taskId}/retry`, {});
  assert.equal(exhausted.res.status, 409);
  assert.equal(exhausted.json.error.code, "MAX_ATTEMPTS_EXCEEDED");
});
