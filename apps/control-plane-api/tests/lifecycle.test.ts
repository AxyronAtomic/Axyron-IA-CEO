import test from "node:test";
import assert from "node:assert/strict";

import { startServer } from "../src/main.ts";
import { getGoalById, listEvidenceBySubject } from "@axyron/db";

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

async function boot(t: test.TestContext) {
  const server = await startServer({ port: 0, host: "127.0.0.1", config: makeConfig() });
  t.after(async () => { await server.close(); });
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
  const json = await res.json() as any;
  return { res, json };
}

async function getJson(url: string, headers: Record<string, string> = authHeaders()) {
  const res = await fetch(url, { method: "GET", headers });
  const json = await res.json() as any;
  return { res, json };
}

async function createGoal(server: { url: string }, extra: Record<string, unknown> = {}) {
  const goalRes = await postJson(`${server.url}/v1/goals`, {
    title: "Lifecycle goal",
    objective: "exercise lifecycle endpoints",
    success_criteria: [{ id: "c1", type: "manual_attestation", description: "x", required: true }],
    ...extra,
  });
  assert.equal(goalRes.res.status, 201);
  return goalRes.json.data.goal.id as string;
}

test("goal transition: planned -> in_progress -> evaluating; invalid 409; unknown status 400", async (t) => {
  const server = await boot(t);
  const goalId = await createGoal(server, { create_initial_plan: true });

  const initial = await getJson(`${server.url}/v1/goals/${goalId}`);
  assert.equal(initial.json.data.goal.status, "planned");

  // planned -> completed is not allowed by the goal state machine.
  const invalid = await postJson(`${server.url}/v1/goals/${goalId}/transition`, { to_status: "completed" });
  assert.equal(invalid.res.status, 409);
  assert.equal(invalid.json.error.code, "INVALID_STATE_TRANSITION");

  const unknown = await postJson(`${server.url}/v1/goals/${goalId}/transition`, { to_status: "not_a_status" });
  assert.equal(unknown.res.status, 400);
  assert.equal(unknown.json.error.code, "VALIDATION_ERROR");

  const inProgress = await postJson(`${server.url}/v1/goals/${goalId}/transition`, { to_status: "in_progress" });
  assert.equal(inProgress.res.status, 200);
  assert.equal(inProgress.json.data.goal.status, "in_progress");
  assert.equal(inProgress.json.data.transition.from_status, "planned");
  assert.equal(inProgress.json.data.transition.applied, true);

  const evaluating = await postJson(`${server.url}/v1/goals/${goalId}/transition`, { to_status: "evaluating" });
  assert.equal(evaluating.res.status, 200);
  assert.equal(evaluating.json.data.goal.status, "evaluating");
});

test("task transition: pending -> ready -> queued -> leased -> running; invalid 409", async (t) => {
  const server = await boot(t);
  const goalId = await createGoal(server);
  const planRes = await postJson(`${server.url}/v1/goals/${goalId}/plans`, {
    rationale: "task lifecycle plan",
    tasks: [{ title: "t1", type: "analysis" }],
  });
  assert.equal(planRes.res.status, 201);
  const taskId = planRes.json.data.tasks[0].id as string;
  assert.equal(planRes.json.data.tasks[0].status, "pending");

  for (const next of ["ready", "queued", "leased", "running"]) {
    const step = await postJson(`${server.url}/v1/tasks/${taskId}/transition`, { to_status: next });
    assert.equal(step.res.status, 200, `expected 200 for step ${next}`);
    assert.equal(step.json.data.task.status, next);
    assert.equal(step.json.data.transition.applied, true);
  }

  // running -> leased goes backwards in the state machine.
  const invalid = await postJson(`${server.url}/v1/tasks/${taskId}/transition`, { to_status: "leased" });
  assert.equal(invalid.res.status, 409);
  assert.equal(invalid.json.error.code, "INVALID_STATE_TRANSITION");

  const unknown = await postJson(`${server.url}/v1/tasks/${taskId}/transition`, { to_status: "nope" });
  assert.equal(unknown.res.status, 400);
  assert.equal(unknown.json.error.code, "VALIDATION_ERROR");

  // Re-applying the current status is an idempotent no-op.
  const same = await postJson(`${server.url}/v1/tasks/${taskId}/transition`, { to_status: "running" });
  assert.equal(same.res.status, 200);
  assert.equal(same.json.data.transition.applied, false);
});

test("goal evidence: attach 201, listed by subject, cross-tenant 403, no auth 401", async (t) => {
  const server = await boot(t);
  const goalId = await createGoal(server);

  const attached = await postJson(`${server.url}/v1/goals/${goalId}/evidence`, {
    kind: "manual_attestation",
    uri_ref: "artifact://local/evidence/goal-1",
    content_hash: "sha256:goal1",
    metadata: { note: "goal evidence" },
  });
  assert.equal(attached.res.status, 201);
  assert.equal(attached.json.data.evidence.subject_type, "goal");
  assert.equal(attached.json.data.evidence.subject_id, goalId);

  const rows = await listEvidenceBySubject(server.db, TENANT, "goal", goalId);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.id, attached.json.data.evidence.id);

  const cross = await postJson(
    `${server.url}/v1/goals/${goalId}/evidence`,
    { kind: "manual_attestation", uri_ref: "artifact://local/evidence/goal-x" },
    authHeaders({ "x-tenant-id": "tenant_other" }),
  );
  assert.equal(cross.res.status, 403);
  assert.equal(cross.json.error.code, "FORBIDDEN");

  const noAuth = await postJson(
    `${server.url}/v1/goals/${goalId}/evidence`,
    { kind: "manual_attestation", uri_ref: "artifact://local/evidence/goal-y" },
    { "content-type": "application/json" },
  );
  assert.equal(noAuth.res.status, 401);
  assert.equal(noAuth.json.error.code, "UNAUTHORIZED");
});

test("idempotency: same Idempotency-Key replays transition response without double side effects", async (t) => {
  const server = await boot(t);
  const goalId = await createGoal(server, { create_initial_plan: true });
  const headers = authHeaders({ "idempotency-key": "idem-transition-1" });

  const first = await postJson(`${server.url}/v1/goals/${goalId}/transition`, { to_status: "in_progress" }, headers);
  assert.equal(first.res.status, 200);
  const second = await postJson(`${server.url}/v1/goals/${goalId}/transition`, { to_status: "in_progress" }, headers);
  assert.equal(second.res.status, 200);
  assert.deepEqual(second.json, first.json);

  const goal = await getGoalById(server.db, TENANT, goalId);
  assert.equal(goal?.status, "in_progress");

  // Only one transition side effect was recorded.
  const audit = await getJson(`${server.url}/v1/audit?tenant=${encodeURIComponent(TENANT)}`);
  const transitions = (audit.json.data as any[]).filter((e) => e.target_type === "goal" && e.action === "transitioned");
  assert.equal(transitions.length, 1);

  // Same key with a different payload is a conflict.
  const conflict = await postJson(`${server.url}/v1/goals/${goalId}/transition`, { to_status: "evaluating" }, headers);
  assert.equal(conflict.res.status, 409);
  assert.equal(conflict.json.error.code, "IDEMPOTENCY_KEY_CONFLICT");
});

test("replan enforces max_replans from config", async (t) => {
  const server = await boot(t);
  const goalId = await createGoal(server);
  const planRes = await postJson(`${server.url}/v1/goals/${goalId}/plans`, {
    rationale: "initial plan",
    tasks: [{ title: "t1" }],
  });
  assert.equal(planRes.res.status, 201);

  const driveFailed = async () => {
    for (const to_status of ["in_progress", "evaluating", "failed"]) {
      const r = await postJson(`${server.url}/v1/goals/${goalId}/transition`, { to_status });
      assert.equal(r.res.status, 200, `transition to ${to_status}: ${JSON.stringify(r.json)}`);
    }
  };

  // defaultMaxReplans = 3 in the test config: three replans are allowed.
  for (let n = 1; n <= 3; n += 1) {
    await driveFailed();
    const ok = await postJson(`${server.url}/v1/goals/${goalId}/replan`, { summary: `replan ${n}` });
    assert.equal(ok.res.status, 201);
    assert.equal(ok.json.data.plan.version, n + 1);
  }

  await driveFailed();
  const blocked = await postJson(`${server.url}/v1/goals/${goalId}/replan`, { summary: "one too many" });
  assert.equal(blocked.res.status, 409);
  assert.equal(blocked.json.error.code, "MAX_REPLANS_EXCEEDED");
  assert.equal(blocked.json.error.details.max_replans, 3);
});
