/**
 * C02 "AI CEO Core" acceptance test - deterministic MVP (no LLM).
 *
 * Exercises the minimum OODA loop over the real control-plane HTTP server backed by
 * SQLite in memory:
 *
 *   Observe/Orient -> goal + plan + tasks            (POST /v1/goals, /v1/goals/:id/plans)
 *   Decide/Act     -> evidence + task evaluation     (POST /v1/tasks/:id/evidence, /evaluate/application)
 *   Evaluate       -> goal evaluation                (POST /v1/goals/:id/evaluate/application)
 *   Gate           -> high-impact approval          (POST /v1/approvals, /v1/approvals/:id/decision)
 *   Replan         -> failed goal gets plan v2       (POST /v1/goals/:id/replan)
 *   Observe again  -> audit trail + outbox events    (GET /v1/audit, outbox_events table)
 *
 * Gaps in the public API that force direct DB seeding (documented, not faked):
 * - There is no endpoint to move a task to `running`: seeded with `updateTaskStatus`.
 * - Task success criteria live in `tasks.policy_context_json` with no public writer:
 *   seeded with SQL (same pattern as api.v1.test.ts).
 * - `POST /v1/tasks/:id/evidence` hard-codes `subject_type = "task"`; goal-scoped evidence
 *   cannot be attached over the API. It is seeded through `insertEvidence` (the same repo
 *   `packages/db/src/repos/evidence.ts` the application adapter reads), so the goal
 *   criterion is still evaluated for real by `evaluateGoal`.
 * - There is no endpoint to move a goal to `in_progress` / `failed`: seeded with `updateGoalStatus`.
 *
 * Every test boots its own server (fresh in-memory DB) and asserts strictly; no branch skips asserts.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { startServer } from "../src/main.ts";
import {
  getApprovalRequestById,
  getGoalById,
  getPlanById,
  getTaskById,
  insertEvidence,
  jsonParam,
  listApprovalDecisionsByRequest,
  ph,
  updateGoalStatus,
  updateTaskStatus,
} from "@axyron/db";

const OWNER_TOKEN = "example-owner-token";
const TENANT = "tenant_local_owner";
const OWNER_USER = "user_local_owner";
const TASK_CRITERION_ID = "task-c1";
const GOAL_CRITERION_ID = "goal-c1";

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

async function boot(t: test.TestContext) {
  const server = await startServer({ port: 0, host: "127.0.0.1", config: makeConfig() });
  t.after(async () => {
    await server.close();
  });
  return server;
}

type TestServer = Awaited<ReturnType<typeof boot>>;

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
  const res = await fetch(url, { method: "GET", headers });
  const json = (await res.json()) as any;
  return { res, json };
}

/** Seeds task success criteria: no public endpoint writes tasks.policy_context_json yet. */
async function seedTaskCriteria(server: TestServer, taskId: string): Promise<void> {
  const row = await getTaskById(server.db, TENANT, taskId);
  assert.ok(row, `task ${taskId} must exist before seeding criteria`);
  const policyContext = {
    ...(row.policy_context ?? {}),
    success_criteria: [
      { id: TASK_CRITERION_ID, type: "manual_attestation", description: "Task evidence required", required: true },
    ],
  };
  await server.db.query(
    `UPDATE tasks SET policy_context_json = ${ph(server.db.kind, 1)} WHERE tenant_id = ${ph(server.db.kind, 2)} AND id = ${ph(server.db.kind, 3)}`,
    [jsonParam(policyContext), TENANT, taskId],
  );
}

/**
 * Seeds goal-scoped evidence: `POST /v1/tasks/:id/evidence` only creates task evidence, and
 * there is no goal evidence endpoint. Uses the same repo the application evidence adapter
 * reads from (`db.evidence.listByGoal` -> `listEvidenceBySubject(..., "goal", ...)`).
 */
async function seedGoalEvidence(server: TestServer, goalId: string): Promise<void> {
  const row = await insertEvidence(server.db, {
    id: `evd_goal_attestation_${goalId}`,
    tenantId: TENANT,
    subjectType: "goal",
    subjectId: goalId,
    kind: "manual_attestation",
    uriRef: `artifact://c02/goal/${goalId}/attestation`,
    contentHash: `sha256:goal-attestation-${goalId}`,
    producerType: "human",
    producerId: OWNER_USER,
    metadata: { criterion_id: GOAL_CRITERION_ID, attested: true },
  });
  assert.equal(row.subject_type, "goal");
  assert.equal(row.subject_id, goalId);
}

async function createGoal(
  server: TestServer,
  body: Record<string, unknown> = {},
): Promise<{ goalId: string; json: any }> {
  const created = await postJson(`${server.url}/v1/goals`, {
    title: "C02 goal",
    objective: "Close the OODA loop",
    success_criteria: [
      { id: GOAL_CRITERION_ID, type: "manual_attestation", description: "Goal attested by evidence", required: true },
    ],
    ...body,
  });
  assert.equal(created.res.status, 201);
  assert.equal(created.json.ok, true);
  return { goalId: created.json.data.goal.id as string, json: created.json };
}

test("C02 OODA: goal -> plan -> tasks -> evidence -> application evaluations complete the goal", async (t) => {
  const server = await boot(t);

  // --- Observe/Orient: goal with a required manual_attestation criterion.
  const { goalId, json: goalJson } = await createGoal(server);
  assert.equal(goalJson.data.goal.status, "draft");
  assert.equal(goalJson.data.goal.tenant_id, TENANT);

  // --- Orient: plan with two tasks.
  const planRes = await postJson(`${server.url}/v1/goals/${goalId}/plans`, {
    rationale: "Two-step deterministic plan",
    tasks: [
      { title: "Collect the facts", type: "analysis" },
      { title: "Verify the outcome", type: "verification" },
    ],
  });
  assert.equal(planRes.res.status, 201);
  assert.equal(planRes.json.ok, true);
  const planId = planRes.json.data.plan.id as string;
  assert.equal(planRes.json.data.plan.version, 1);
  assert.equal(planRes.json.data.plan.trigger, "initial");
  assert.equal(planRes.json.data.plan.status, "active");
  const taskIds = (planRes.json.data.tasks as any[]).map((task) => task.id as string);
  assert.equal(taskIds.length, 2);
  for (const task of planRes.json.data.tasks as any[]) {
    assert.equal(task.status, "pending");
    assert.equal(task.goal_id, goalId);
    assert.equal(task.plan_id, planId);
  }

  const goalAfterPlan = await getJson(`${server.url}/v1/goals/${goalId}`);
  assert.equal(goalAfterPlan.res.status, 200);
  assert.equal(goalAfterPlan.json.data.goal.status, "planned");
  assert.equal(goalAfterPlan.json.data.goal.current_plan_id, planId);

  // --- Decide/Act: evidence-gated evaluation per task, then running -> succeeded.
  for (const taskId of taskIds) {
    await seedTaskCriteria(server, taskId);

    const noEvidence = await postJson(`${server.url}/v1/tasks/${taskId}/evaluate/application`, {});
    assert.equal(noEvidence.res.status, 409);
    assert.equal(noEvidence.json.error.code, "EVIDENCE_REQUIRED");

    const running = await updateTaskStatus(server.db, TENANT, taskId, "running");
    assert.equal(running?.status, "running");

    const evidence = await postJson(`${server.url}/v1/tasks/${taskId}/evidence`, {
      kind: "manual_attestation",
      uri_ref: `artifact://c02/task/${taskId}/evidence`,
      content_hash: `sha256:task-evidence-${taskId}`,
      metadata: { criterion_id: TASK_CRITERION_ID, attested: true },
    });
    assert.equal(evidence.res.status, 201);
    assert.equal(evidence.json.data.evidence.subject_type, "task");
    assert.equal(evidence.json.data.evidence.subject_id, taskId);

    const evaluated = await postJson(`${server.url}/v1/tasks/${taskId}/evaluate/application`, {});
    assert.equal(evaluated.res.status, 200);
    assert.equal(evaluated.json.data.task.status, "succeeded");
    assert.equal(evaluated.json.data.evaluation.status, "satisfied");
    const criteria = evaluated.json.data.evaluation.criteria as any[];
    assert.equal(criteria.length, 1);
    assert.equal(criteria[0].criterion_id, TASK_CRITERION_ID);
    assert.equal(criteria[0].satisfied, true);
  }

  // --- Evaluate goal: needs goal-scoped evidence (seeded, see helper) and in_progress.
  await seedGoalEvidence(server, goalId);
  const inProgress = await updateGoalStatus(server.db, TENANT, goalId, "in_progress");
  assert.equal(inProgress?.status, "in_progress");

  const goalEvaluated = await postJson(`${server.url}/v1/goals/${goalId}/evaluate/application`, {});
  assert.equal(goalEvaluated.res.status, 200);
  assert.equal(goalEvaluated.json.data.goal.status, "completed");
  assert.equal(goalEvaluated.json.data.evaluation.status, "satisfied");
  assert.deepEqual(goalEvaluated.json.data.task_summary, {
    total: 2,
    satisfied: 2,
    failed: 0,
    blocked: 0,
    pending: 0,
  });

  const finalGoal = await getGoalById(server.db, TENANT, goalId);
  assert.equal(finalGoal?.status, "completed");
});

test("C02 approval gate: high-impact action stays pending until payload-hash-bound approval", async (t) => {
  const server = await boot(t);
  const { goalId } = await createGoal(server, { title: "Approval goal", objective: "Gate a payment" });

  const requested = await postJson(`${server.url}/v1/approvals`, {
    goal_id: goalId,
    reason: "Pay the vendor invoice",
    action: "payment.execute",
    risk_level: "high",
  });
  assert.equal(requested.res.status, 201);
  assert.equal(requested.json.ok, true);
  const approval = requested.json.data.approval;
  assert.equal(approval.status, "pending");
  assert.equal(approval.action_type, "payment.execute");
  assert.equal(approval.risk_level, "high");
  assert.equal(approval.subject_type, "goal");
  assert.equal(approval.subject_id, goalId);
  assert.equal(approval.goal_id, goalId);
  assert.match(approval.payload_hash as string, /^sha256:[0-9a-f]{64}$/);

  const pendingRow = await getApprovalRequestById(server.db, TENANT, approval.id);
  assert.equal(pendingRow?.status, "pending");
  assert.equal(pendingRow?.action_type, "payment.execute");
  assert.equal(pendingRow?.risk_level, "high");

  // Wrong payload hash must not flip the request.
  const mismatched = await postJson(`${server.url}/v1/approvals/${approval.id}/decision`, {
    decision: "approve",
    payload_hash: "sha256:deadbeef",
  });
  assert.equal(mismatched.res.status, 409);
  assert.equal(mismatched.json.error.code, "APPROVAL_PAYLOAD_MISMATCH");
  assert.equal((await getApprovalRequestById(server.db, TENANT, approval.id))?.status, "pending");

  // Correct hash approves and records an append-only decision.
  const approved = await postJson(`${server.url}/v1/approvals/${approval.id}/decision`, {
    decision: "approve",
    payload_hash: approval.payload_hash,
    reason: "Owner approved the payment",
  });
  assert.equal(approved.res.status, 200);
  assert.equal(approved.json.data.approval.status, "approved");
  assert.equal(approved.json.data.approval.decided_by, OWNER_USER);
  assert.equal(approved.json.data.decision.decision, "approve");

  assert.equal((await getApprovalRequestById(server.db, TENANT, approval.id))?.status, "approved");
  const decisions = await listApprovalDecisionsByRequest(server.db, {
    tenantId: TENANT,
    approvalRequestId: approval.id,
  });
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0]?.decision, "approve");
  assert.equal(decisions[0]?.payload_hash, approval.payload_hash);
});

test("C02 replan: failed goal gets plan v2 active and the previous plan superseded", async (t) => {
  const server = await boot(t);
  const { goalId } = await createGoal(server, { title: "Replan goal", objective: "Recover from failure" });

  const planRes = await postJson(`${server.url}/v1/goals/${goalId}/plans`, {
    rationale: "First attempt",
    tasks: [{ title: "First attempt task", type: "analysis" }],
  });
  assert.equal(planRes.res.status, 201);
  const planV1Id = planRes.json.data.plan.id as string;
  assert.equal(planRes.json.data.plan.version, 1);
  assert.equal(planRes.json.data.plan.status, "active");

  // No public endpoint moves a goal to failed yet.
  const failed = await updateGoalStatus(server.db, TENANT, goalId, "failed");
  assert.equal(failed?.status, "failed");

  const replanned = await postJson(`${server.url}/v1/goals/${goalId}/replan`, {
    summary: "New approach after the failure",
  });
  assert.equal(replanned.res.status, 201);
  assert.equal(replanned.json.data.goal.status, "planned");
  assert.equal(replanned.json.data.plan.version, 2);
  assert.equal(replanned.json.data.plan.status, "active");
  assert.deepEqual(replanned.json.data.superseded_plan_ids, [planV1Id]);

  const newPlanId = replanned.json.data.plan.id as string;
  assert.notEqual(newPlanId, planV1Id);
  assert.equal((await getPlanById(server.db, TENANT, planV1Id))?.status, "superseded");
  assert.equal((await getPlanById(server.db, TENANT, newPlanId))?.status, "active");
  const goalRow = await getGoalById(server.db, TENANT, goalId);
  assert.equal(goalRow?.status, "planned");
  assert.equal(goalRow?.current_plan_id, newPlanId);
});

test("C02 observability: audit trail and outbox events cover the whole OODA cycle", async (t) => {
  const server = await boot(t);

  // --- goal + plan + task in one call
  const { goalId, json: goalJson } = await createGoal(server, {
    title: "C02 audit trail",
    objective: "Emit audit + outbox for every OODA stage",
    create_initial_plan: true,
    plan: { rationale: "Bootstrap plan", tasks: [{ title: "Audit task", type: "analysis" }] },
  });
  assert.equal(goalJson.data.goal.status, "planned");
  const taskId = goalJson.data.tasks[0].id as string;

  // --- task: criteria gate, running, evidence, application evaluation
  await seedTaskCriteria(server, taskId);
  const running = await updateTaskStatus(server.db, TENANT, taskId, "running");
  assert.equal(running?.status, "running");
  const evidence = await postJson(`${server.url}/v1/tasks/${taskId}/evidence`, {
    kind: "manual_attestation",
    uri_ref: `artifact://c02/audit/task/${taskId}`,
    metadata: { criterion_id: TASK_CRITERION_ID, attested: true },
  });
  assert.equal(evidence.res.status, 201);
  const taskEval = await postJson(`${server.url}/v1/tasks/${taskId}/evaluate/application`, {});
  assert.equal(taskEval.res.status, 200);
  assert.equal(taskEval.json.data.task.status, "succeeded");

  // --- goal: goal evidence + in_progress, then application evaluation
  await seedGoalEvidence(server, goalId);
  const inProgress = await updateGoalStatus(server.db, TENANT, goalId, "in_progress");
  assert.equal(inProgress?.status, "in_progress");
  const goalEval = await postJson(`${server.url}/v1/goals/${goalId}/evaluate/application`, {});
  assert.equal(goalEval.res.status, 200);
  assert.equal(goalEval.json.data.goal.status, "completed");

  // --- approval request + decision
  const approvalReq = await postJson(`${server.url}/v1/approvals`, {
    goal_id: goalId,
    reason: "Pay for the audited work",
    action: "payment.execute",
    risk_level: "high",
  });
  assert.equal(approvalReq.res.status, 201);
  const approvalId = approvalReq.json.data.approval.id as string;
  const approvalHash = approvalReq.json.data.approval.payload_hash as string;
  const approved = await postJson(`${server.url}/v1/approvals/${approvalId}/decision`, {
    decision: "approve",
    payload_hash: approvalHash,
  });
  assert.equal(approved.res.status, 200);
  assert.equal(approved.json.data.approval.status, "approved");

  // --- replan after a seeded failure
  const failed = await updateGoalStatus(server.db, TENANT, goalId, "failed");
  assert.equal(failed?.status, "failed");
  const replanned = await postJson(`${server.url}/v1/goals/${goalId}/replan`, { summary: "After failure" });
  assert.equal(replanned.res.status, 201);
  assert.equal(replanned.json.data.plan.version, 2);

  // --- audit trail via the public endpoint
  const audit = await getJson(`${server.url}/v1/audit?tenant=${encodeURIComponent(TENANT)}`);
  assert.equal(audit.res.status, 200);
  assert.equal(audit.json.ok, true);
  const events = audit.json.data as any[];
  assert.ok(events.length >= 9, `expected >= 9 audit events, got ${events.length}`);
  for (const event of events) {
    assert.equal(event.tenant_id, TENANT);
    assert.equal(typeof event.id, "string");
    assert.equal(typeof event.action, "string");
  }
  const hasAudit = (targetType: string, action: string) =>
    events.some((event) => event.target_type === targetType && event.action === action);
  assert.ok(hasAudit("goal", "created"), "audit: goal created");
  assert.ok(hasAudit("plan", "created"), "audit: plan created");
  assert.ok(hasAudit("task", "created"), "audit: task created");
  assert.ok(hasAudit("evidence", "attached"), "audit: evidence attached");
  assert.ok(hasAudit("task", "evaluated"), "audit: task evaluated");
  assert.ok(hasAudit("goal", "evaluated"), "audit: goal evaluated");
  assert.ok(hasAudit("approval", "requested"), "audit: approval requested");
  assert.ok(hasAudit("approval", "decided"), "audit: approval decided");
  assert.ok(hasAudit("goal", "replanned"), "audit: goal replanned");

  // --- outbox events persisted by the flow
  const outbox = await server.db.query<{
    event_type: string;
    tenant_id: string;
    producer: string;
    status: string;
  }>(
    `SELECT event_type, tenant_id, producer, status FROM outbox_events WHERE tenant_id = ${ph(server.db.kind, 1)}`,
    [TENANT],
  );
  assert.ok(outbox.rows.length >= 9, `expected >= 9 outbox events, got ${outbox.rows.length}`);
  for (const row of outbox.rows) {
    assert.equal(row.tenant_id, TENANT);
    assert.equal(row.status, "pending");
  }
  const eventTypes = new Set(outbox.rows.map((row) => row.event_type));
  for (const expected of [
    "axyron.goal.created.v1",
    "axyron.plan.created.v1",
    "axyron.task.created.v1",
    "axyron.evidence.attached.v1",
    "axyron.task.evaluated.v1",
    "axyron.goal.evaluated.v1",
    "axyron.approval.requested.v1",
    "axyron.approval.decided.v1",
    "axyron.goal.replanned.v1",
  ]) {
    assert.ok(eventTypes.has(expected), `missing outbox event ${expected}`);
  }
  assert.ok(outbox.rows.some((row) => row.producer === "control-plane-api"), "outbox: HTTP mutation producer");
  assert.ok(outbox.rows.some((row) => row.producer === "axyron.application"), "outbox: application producer");
});
