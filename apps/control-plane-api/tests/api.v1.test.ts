import test from "node:test";
import assert from "node:assert/strict";

import { startServer } from "../src/main.ts";
import {
  getPlanById,
  getTaskById,
  jsonParam,
  ph,
  updateGoalStatus,
  updateTaskStatus,
} from "@axyron/db";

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

test("happy path: goal -> plan -> task -> evidence -> evaluate (deterministic)", async (t) => {
  const server = await boot(t);

  const goalRes = await postJson(`${server.url}/v1/goals`, {
    title: "Ship MVP",
    objective: "Validate vertical slice",
    success_criteria: [
      { id: "c1", type: "manual_attestation", description: "Evidence exists", required: true },
    ],
  });
  assert.equal(goalRes.res.status, 201);
  assert.equal(goalRes.json.ok, true);
  const goalId = goalRes.json.data.goal.id as string;
  assert.equal(goalRes.json.data.goal.status, "draft");

  const planRes = await postJson(`${server.url}/v1/goals/${goalId}/plans`, {
    rationale: "Initial plan",
    tasks: [{ title: "Do the thing", type: "analysis" }],
  });
  assert.equal(planRes.res.status, 201);
  const planId = planRes.json.data.plan.id as string;
  const taskId = planRes.json.data.tasks[0].id as string;
  assert.equal(planRes.json.data.plan.version, 1);
  assert.equal(planRes.json.data.tasks[0].status, "pending");

  // evidence required before evaluation
  const evalNoEvidence = await postJson(`${server.url}/v1/tasks/${taskId}/evaluate`, {
    decision: "pass",
    criteria_type: "manual_attestation",
  });
  assert.equal(evalNoEvidence.res.status, 409);
  assert.equal(evalNoEvidence.json.error.code, "EVIDENCE_REQUIRED");

  const evidenceRes = await postJson(`${server.url}/v1/tasks/${taskId}/evidence`, {
    kind: "manual_attestation",
    uri_ref: "artifact://local/evidence/1",
    content_hash: "sha256:abc123",
    metadata: { note: "done" },
  });
  assert.equal(evidenceRes.res.status, 201);
  assert.equal(evidenceRes.json.data.evidence.subject_type, "task");
  assert.equal(evidenceRes.json.data.evidence.subject_id, taskId);

  const evalRes = await postJson(`${server.url}/v1/tasks/${taskId}/evaluate`, {
    decision: "pass",
    criteria_type: "manual_attestation",
    note: "operator confirmed",
  });
  assert.equal(evalRes.res.status, 200);
  assert.equal(evalRes.json.data.evaluation.passed, true);
  assert.equal(evalRes.json.data.task.status, "succeeded");

  const getGoal = await getJson(`${server.url}/v1/goals/${goalId}`);
  assert.equal(getGoal.res.status, 200);
  assert.equal(getGoal.json.data.goal.current_plan_id, planId);
  assert.equal(getGoal.json.data.tasks[0].status, "succeeded");
});

test("tenant isolation: missing auth 401, wrong/missing tenant 403, no cross-tenant leak", async (t) => {
  const server = await boot(t);

  const noAuth = await getJson(`${server.url}/v1/goals`, { "content-type": "application/json" });
  assert.equal(noAuth.res.status, 401);
  assert.equal(noAuth.json.error.code, "UNAUTHORIZED");

  const missingTenant = await getJson(`${server.url}/v1/goals`, {
    "content-type": "application/json",
    authorization: `Bearer ${OWNER_TOKEN}`,
  });
  assert.equal(missingTenant.res.status, 403);
  assert.equal(missingTenant.json.error.code, "FORBIDDEN");

  const wrongTenant = await getJson(`${server.url}/v1/goals`, {
    "content-type": "application/json",
    authorization: `Bearer ${OWNER_TOKEN}`,
    "x-tenant-id": "tenant_other",
  });
  assert.equal(wrongTenant.res.status, 403);
  assert.equal(wrongTenant.json.error.code, "FORBIDDEN");

  // create a resource in owner tenant
  const goalRes = await postJson(`${server.url}/v1/goals`, {
    title: "Secret goal",
    objective: "should not leak",
    success_criteria: [{ id: "c1", type: "manual_attestation", description: "x", required: true }],
  });
  assert.equal(goalRes.res.status, 201);
  const goalId = goalRes.json.data.goal.id as string;

  // cross-tenant fetch by id must not leak existence: guard rejects before lookup => 403
  const cross = await getJson(`${server.url}/v1/goals/${goalId}`, {
    "content-type": "application/json",
    authorization: `Bearer ${OWNER_TOKEN}`,
    "x-tenant-id": "tenant_other",
  });
  assert.equal(cross.res.status, 403);
  assert.equal(cross.json.error.code, "FORBIDDEN");
  // body must not contain the goal
  assert.equal(JSON.stringify(cross.json).includes("Secret goal"), false);
});

test("invalid task transition is rejected with 409 (state machine enforced)", async (t) => {
  const server = await boot(t);

  // create goal+plan+task
  const goalRes = await postJson(`${server.url}/v1/goals`, {
    title: "Transition test",
    objective: "Check guard",
    success_criteria: [{ id: "c1", type: "task_status", description: "x", required: true }],
    create_initial_plan: true,
    plan: { rationale: "p", tasks: [{ title: "t1" }] },
  });
  assert.equal(goalRes.res.status, 201);
  const taskId = goalRes.json.data.tasks[0].id as string;

  // attach evidence so evaluation gets past evidence check
  const ev = await postJson(`${server.url}/v1/tasks/${taskId}/evidence`, {
    kind: "manual_attestation",
    uri_ref: "artifact://e/2",
  });
  assert.equal(ev.res.status, 201);

  // Force task to a terminal status by evaluating once (pass => succeeded), then try an invalid re-evaluation path.
  const ok = await postJson(`${server.url}/v1/tasks/${taskId}/evaluate`, { decision: "pass", criteria_type: "task_status" });
  assert.equal(ok.res.status, 200);
  assert.equal(ok.json.data.task.status, "succeeded");

  // A second evaluation with fail would try to move succeeded->failed (not allowed). Should be 409.
  const bad = await postJson(`${server.url}/v1/tasks/${taskId}/evaluate`, { decision: "fail", criteria_type: "task_status" });
  assert.equal(bad.res.status, 409);
  assert.equal(bad.json.error.code, "INVALID_STATE_TRANSITION");
});

test("audit is append-only and scoped by tenant; records mutations", async (t) => {
  const server = await boot(t);

  const goalRes = await postJson(`${server.url}/v1/goals`, {
    title: "Audit test",
    objective: "audit",
    success_criteria: [{ id: "c1", type: "manual_attestation", description: "x", required: true }],
  });
  const goalId = goalRes.json.data.goal.id as string;
  await postJson(`${server.url}/v1/goals/${goalId}/plans`, { rationale: "p", tasks: [{ title: "t1" }] });

  const audit = await getJson(`${server.url}/v1/audit?tenant=${encodeURIComponent(TENANT)}`);
  assert.equal(audit.res.status, 200);
  assert.equal(audit.json.ok, true);
  const events = audit.json.data as any[];
  assert.ok(events.length >= 2, "expected audit events for goal+plan+task creation");
  // all scoped to tenant
  for (const e of events) {
    assert.equal(e.tenant_id, TENANT);
    assert.equal(typeof e.id, "string");
    assert.equal(typeof e.action, "string");
  }
  // contains goal created
  assert.ok(events.some((e) => e.target_type === "goal" && e.action === "created"));
  assert.ok(events.some((e) => e.target_type === "plan" && e.action === "created"));

  // append-only at DB level is enforced by triggers (migration 001). We verify via API surface: no delete/update endpoint exists.
  const del = await fetch(`${server.url}/v1/audit/${events[0].id}`, { method: "DELETE", headers: authHeaders() });
  assert.equal(del.status, 404);
});

test("idempotency key replays same response for same mutation", async (t) => {
  const server = await boot(t);
  const headers = authHeaders({ "idempotency-key": "idem-goal-1" });
  const body = {
    title: "Idem goal",
    objective: "same",
    success_criteria: [{ id: "c1", type: "manual_attestation", description: "x", required: true }],
  };
  const a = await postJson(`${server.url}/v1/goals`, body, headers);
  const b = await postJson(`${server.url}/v1/goals`, body, headers);
  assert.equal(a.res.status, 201);
  assert.equal(b.res.status, 201);
  assert.equal(a.json.data.goal.id, b.json.data.goal.id);

  // same key, different payload => conflict
  const c = await postJson(`${server.url}/v1/goals`, { ...body, title: "Different" }, headers);
  assert.equal(c.res.status, 409);
  assert.equal(c.json.error.code, "IDEMPOTENCY_KEY_CONFLICT");
});

// ---------------------------------------------------------------------------
// Application use-case endpoints (Fase 1b wiring)
// ---------------------------------------------------------------------------

type TestServer = Awaited<ReturnType<typeof boot>>;

async function setupGoalPlanTask(server: TestServer) {
  const goalRes = await postJson(`${server.url}/v1/goals`, {
    title: "Application flow goal",
    objective: "exercise application endpoints",
    success_criteria: [{ id: "c1", type: "manual_attestation", description: "x", required: true }],
  });
  assert.equal(goalRes.res.status, 201);
  const goalId = goalRes.json.data.goal.id as string;

  const planRes = await postJson(`${server.url}/v1/goals/${goalId}/plans`, {
    rationale: "initial",
    tasks: [{ title: "t1", type: "analysis" }],
  });
  assert.equal(planRes.res.status, 201);

  return {
    goalId,
    planId: planRes.json.data.plan.id as string,
    taskId: planRes.json.data.tasks[0].id as string,
  };
}

test("application evaluate task: evidence required, then running task with attestation succeeds", async (t) => {
  const server = await boot(t);
  const { taskId } = await setupGoalPlanTask(server);

  // The public API cannot set task criteria or status yet: seed them directly on the real DB.
  const row = await getTaskById(server.db, TENANT, taskId);
  assert.ok(row, "task row must exist");
  const policyContext = {
    ...(row.policy_context ?? {}),
    success_criteria: [{ id: "c1", type: "manual_attestation", description: "evidence", required: true }],
  };
  await server.db.query(
    `UPDATE tasks SET policy_context_json = ${ph(server.db.kind, 1)} WHERE tenant_id = ${ph(server.db.kind, 2)} AND id = ${ph(server.db.kind, 3)}`,
    [jsonParam(policyContext), TENANT, taskId],
  );

  const noEvidence = await postJson(`${server.url}/v1/tasks/${taskId}/evaluate/application`, {});
  assert.equal(noEvidence.res.status, 409);
  assert.equal(noEvidence.json.error.code, "EVIDENCE_REQUIRED");

  await updateTaskStatus(server.db, TENANT, taskId, "running");

  const evidence = await postJson(`${server.url}/v1/tasks/${taskId}/evidence`, {
    kind: "manual_attestation",
    uri_ref: "artifact://local/evidence/app-1",
    content_hash: "sha256:app1",
  });
  assert.equal(evidence.res.status, 201);

  const evaluated = await postJson(`${server.url}/v1/tasks/${taskId}/evaluate/application`, {});
  assert.equal(evaluated.res.status, 200);
  assert.equal(evaluated.json.data.task.status, "succeeded");
  assert.equal(evaluated.json.data.evaluation.status, "satisfied");
});

test("application replan: rejects planned goal, replans failed goal with new plan version", async (t) => {
  const server = await boot(t);
  const { goalId, planId } = await setupGoalPlanTask(server);

  const invalid = await postJson(`${server.url}/v1/goals/${goalId}/replan`, { summary: "too early" });
  assert.equal(invalid.res.status, 409);
  assert.equal(invalid.json.error.code, "INVALID_STATE_TRANSITION");

  // Seed a failed goal (the public API has no endpoint to move a goal to failed yet).
  await updateGoalStatus(server.db, TENANT, goalId, "failed");

  const replanned = await postJson(`${server.url}/v1/goals/${goalId}/replan`, { summary: "new approach" });
  assert.equal(replanned.res.status, 201);
  assert.equal(replanned.json.data.goal.status, "planned");
  assert.equal(replanned.json.data.plan.version, 2);
  assert.deepEqual(replanned.json.data.superseded_plan_ids, [planId]);

  const oldPlan = await getPlanById(server.db, TENANT, planId);
  assert.equal(oldPlan?.status, "superseded");
});

test("approvals: request, payload-hash binding, approve/reject, tenant scope", async (t) => {
  const server = await boot(t);
  const goalRes = await postJson(`${server.url}/v1/goals`, {
    title: "Approval goal",
    objective: "approvals",
    success_criteria: [{ id: "c1", type: "manual_attestation", description: "x", required: true }],
  });
  assert.equal(goalRes.res.status, 201);
  const goalId = goalRes.json.data.goal.id as string;

  const req = await postJson(`${server.url}/v1/approvals`, {
    goal_id: goalId,
    reason: "pay vendor",
    action: "payment.execute",
    risk_level: "high",
  });
  assert.equal(req.res.status, 201);
  assert.equal(req.json.data.approval.status, "pending");
  const approvalId = req.json.data.approval.id as string;
  const hash = req.json.data.approval.payload_hash as string;
  assert.match(hash, /^sha256:/);

  // Wrong payload hash is rejected (binding).
  const badHash = await postJson(`${server.url}/v1/approvals/${approvalId}/decision`, {
    decision: "approve",
    payload_hash: "sha256:deadbeef",
  });
  assert.equal(badHash.res.status, 409);
  assert.equal(badHash.json.error.code, "APPROVAL_PAYLOAD_MISMATCH");

  // Cross-tenant decision is rejected by the tenant guard.
  const crossTenant = await postJson(
    `${server.url}/v1/approvals/${approvalId}/decision`,
    { decision: "approve", payload_hash: hash },
    authHeaders({ "x-tenant-id": "tenant_other" }),
  );
  assert.equal(crossTenant.res.status, 403);

  const approved = await postJson(`${server.url}/v1/approvals/${approvalId}/decision`, {
    decision: "approve",
    payload_hash: hash,
  });
  assert.equal(approved.res.status, 200);
  assert.equal(approved.json.data.approval.status, "approved");

  const req2 = await postJson(`${server.url}/v1/approvals`, {
    goal_id: goalId,
    reason: "second request",
    action: "payment.execute",
    risk_level: "high",
  });
  assert.equal(req2.res.status, 201);
  const rejected = await postJson(`${server.url}/v1/approvals/${req2.json.data.approval.id}/decision`, {
    decision: "reject",
    payload_hash: req2.json.data.approval.payload_hash,
    reason: "denied",
  });
  assert.equal(rejected.res.status, 200);
  assert.equal(rejected.json.data.approval.status, "rejected");
});

test("application endpoints: missing auth 401 and wrong tenant 403", async (t) => {
  const server = await boot(t);
  const body = { reason: "x", action: "payment.execute", risk_level: "high" };

  const noAuth = await postJson(`${server.url}/v1/approvals`, body, { "content-type": "application/json" });
  assert.equal(noAuth.res.status, 401);

  const wrongTenant = await postJson(
    `${server.url}/v1/approvals`,
    body,
    authHeaders({ "x-tenant-id": "tenant_other" }),
  );
  assert.equal(wrongTenant.res.status, 403);

  const replanWrongTenant = await postJson(
    `${server.url}/v1/goals/goal_missing/replan`,
    {},
    authHeaders({ "x-tenant-id": "tenant_other" }),
  );
  assert.equal(replanWrongTenant.res.status, 403);
});
