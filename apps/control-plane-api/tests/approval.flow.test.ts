/**
 * Approval decision continuation (C02 X-03/R-02).
 *
 * Covers, over the real control-plane HTTP server backed by in-memory SQLite:
 * - approving an approval bound to a `pending_approval` goal/task continues the
 *   flow (goal -> planned, task -> ready) inside the decision transaction,
 * - rejecting continues it to `rejected`,
 * - an entity that is not `pending_approval` keeps its status and the decision
 *   still succeeds,
 * - the continuation is audited, and the decision endpoint keeps its auth/tenant
 *   guarantees (401 without token, 403 for missing/cross tenant).
 *
 * The API has no endpoint to move a goal/task into `pending_approval`, so tests
 * seed that state through the same repos (`updateGoalStatus`/`updateTaskStatus`)
 * the rest of the suite uses.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { startServer } from "../src/main.ts";
import {
  getApprovalRequestById,
  getGoalById,
  getTaskById,
  updateGoalStatus,
  updateTaskStatus,
} from "@axyron/db";

const OWNER_TOKEN = "example-owner-token";
const TENANT = "tenant_local_owner";
const OTHER_TENANT = "tenant_other";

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

async function createGoal(server: TestServer, body: Record<string, unknown> = {}): Promise<string> {
  const created = await postJson(`${server.url}/v1/goals`, {
    title: "Approval flow goal",
    objective: "Exercise approval decision continuation",
    success_criteria: [
      { id: "c1", type: "manual_attestation", description: "Evidence exists", required: true },
    ],
    ...body,
  });
  assert.equal(created.res.status, 201);
  assert.equal(created.json.ok, true);
  return created.json.data.goal.id as string;
}

async function createApproval(
  server: TestServer,
  subject: { goal_id?: string; task_id?: string },
): Promise<{ id: string; payload_hash: string; status: string }> {
  const requested = await postJson(`${server.url}/v1/approvals`, {
    ...subject,
    reason: "Gate the next step",
    action: "payment.execute",
    risk_level: "high",
  });
  assert.equal(requested.res.status, 201);
  assert.equal(requested.json.ok, true);
  return requested.json.data.approval as { id: string; payload_hash: string; status: string };
}

async function decide(
  server: TestServer,
  approvalId: string,
  payloadHash: string,
  decision: "approve" | "reject",
  headers: Record<string, string> = authHeaders(),
) {
  return postJson(
    `${server.url}/v1/approvals/${approvalId}/decision`,
    { decision, payload_hash: payloadHash },
    headers,
  );
}

test("approval continuation: pending_approval goal -> planned on approve and -> rejected on reject", async (t) => {
  const server = await boot(t);

  // --- approve: goal pending_approval -> planned
  const approvedGoalId = await createGoal(server, { title: "Goal to approve" });
  const seededApprove = await updateGoalStatus(server.db, TENANT, approvedGoalId, "pending_approval");
  assert.equal(seededApprove?.status, "pending_approval");
  const approveApproval = await createApproval(server, { goal_id: approvedGoalId });

  const approved = await decide(server, approveApproval.id, approveApproval.payload_hash, "approve");
  assert.equal(approved.res.status, 200);
  assert.equal(approved.json.data.approval.status, "approved");
  assert.equal(approved.json.data.decision.decision, "approve");
  assert.equal((await getGoalById(server.db, TENANT, approvedGoalId))?.status, "planned");

  // --- reject: goal pending_approval -> rejected
  const rejectedGoalId = await createGoal(server, { title: "Goal to reject" });
  const seededReject = await updateGoalStatus(server.db, TENANT, rejectedGoalId, "pending_approval");
  assert.equal(seededReject?.status, "pending_approval");
  const rejectApproval = await createApproval(server, { goal_id: rejectedGoalId });

  const rejected = await decide(server, rejectApproval.id, rejectApproval.payload_hash, "reject");
  assert.equal(rejected.res.status, 200);
  assert.equal(rejected.json.data.approval.status, "rejected");
  assert.equal(rejected.json.data.decision.decision, "reject");
  assert.equal((await getGoalById(server.db, TENANT, rejectedGoalId))?.status, "rejected");

  // --- continuation is audited on the goal, next to the approval decision audit
  const audit = await getJson(`${server.url}/v1/audit?tenant=${encodeURIComponent(TENANT)}`);
  assert.equal(audit.res.status, 200);
  const events = audit.json.data as any[];
  const hasGoalEvent = (action: string, goalId: string) =>
    events.some((event) => event.target_type === "goal" && event.action === action && event.target_id === goalId);
  assert.ok(hasGoalEvent("approved", approvedGoalId), "audit: goal approved after approval");
  assert.ok(hasGoalEvent("rejected", rejectedGoalId), "audit: goal rejected after approval");
  assert.ok(
    events.some((event) => event.target_type === "approval" && event.action === "decided"),
    "audit: approval decision is still recorded",
  );
});

test("approval continuation: pending_approval task -> ready on approve and -> rejected on reject", async (t) => {
  const server = await boot(t);
  const goalId = await createGoal(server, { title: "Task continuation goal" });
  const planRes = await postJson(`${server.url}/v1/goals/${goalId}/plans`, {
    rationale: "Two tasks for approval continuation",
    tasks: [
      { title: "Task to approve", type: "analysis" },
      { title: "Task to reject", type: "analysis" },
    ],
  });
  assert.equal(planRes.res.status, 201);
  const taskIds = (planRes.json.data.tasks as any[]).map((task) => task.id as string);
  assert.equal(taskIds.length, 2);
  const [approveTaskId, rejectTaskId] = taskIds as [string, string];

  // --- approve: task pending_approval -> ready
  const seededApprove = await updateTaskStatus(server.db, TENANT, approveTaskId, "pending_approval");
  assert.equal(seededApprove?.status, "pending_approval");
  const approveApproval = await createApproval(server, { task_id: approveTaskId });
  const approved = await decide(server, approveApproval.id, approveApproval.payload_hash, "approve");
  assert.equal(approved.res.status, 200);
  assert.equal((await getTaskById(server.db, TENANT, approveTaskId))?.status, "ready");

  // --- reject: task pending_approval -> rejected
  const seededReject = await updateTaskStatus(server.db, TENANT, rejectTaskId, "pending_approval");
  assert.equal(seededReject?.status, "pending_approval");
  const rejectApproval = await createApproval(server, { task_id: rejectTaskId });
  const rejected = await decide(server, rejectApproval.id, rejectApproval.payload_hash, "reject");
  assert.equal(rejected.res.status, 200);
  assert.equal((await getTaskById(server.db, TENANT, rejectTaskId))?.status, "rejected");

  // --- the goal is untouched by task-scoped approvals
  assert.equal((await getGoalById(server.db, TENANT, goalId))?.status, "planned");
});

test("approval continuation: non-pending entity keeps its status and the decision still succeeds", async (t) => {
  const server = await boot(t);

  // Goal in `draft` (not pending_approval).
  const goalId = await createGoal(server, { title: "Draft goal" });
  assert.equal((await getGoalById(server.db, TENANT, goalId))?.status, "draft");
  const goalApproval = await createApproval(server, { goal_id: goalId });
  const goalDecision = await decide(server, goalApproval.id, goalApproval.payload_hash, "approve");
  assert.equal(goalDecision.res.status, 200);
  assert.equal(goalDecision.json.data.approval.status, "approved");
  assert.equal((await getGoalById(server.db, TENANT, goalId))?.status, "draft");

  // Task in `pending` (not pending_approval).
  const taskGoalId = await createGoal(server, { title: "Task goal" });
  const planRes = await postJson(`${server.url}/v1/goals/${taskGoalId}/plans`, {
    rationale: "One plain task",
    tasks: [{ title: "Plain task", type: "analysis" }],
  });
  assert.equal(planRes.res.status, 201);
  const taskId = planRes.json.data.tasks[0].id as string;
  assert.equal((await getTaskById(server.db, TENANT, taskId))?.status, "pending");
  const taskApproval = await createApproval(server, { task_id: taskId });
  const taskDecision = await decide(server, taskApproval.id, taskApproval.payload_hash, "approve");
  assert.equal(taskDecision.res.status, 200);
  assert.equal(taskDecision.json.data.approval.status, "approved");
  assert.equal((await getTaskById(server.db, TENANT, taskId))?.status, "pending");
});

test("approval decision: missing auth is 401 and missing/cross tenant is 403", async (t) => {
  const server = await boot(t);
  const goalId = await createGoal(server, { title: "Tenant guard goal" });
  const approval = await createApproval(server, { goal_id: goalId });

  const noAuth = await postJson(
    `${server.url}/v1/approvals/${approval.id}/decision`,
    { decision: "approve", payload_hash: approval.payload_hash },
    { "content-type": "application/json" },
  );
  assert.equal(noAuth.res.status, 401);
  assert.equal(noAuth.json.error.code, "UNAUTHORIZED");

  const missingTenant = await postJson(
    `${server.url}/v1/approvals/${approval.id}/decision`,
    { decision: "approve", payload_hash: approval.payload_hash },
    { "content-type": "application/json", authorization: `Bearer ${OWNER_TOKEN}` },
  );
  assert.equal(missingTenant.res.status, 403);
  assert.equal(missingTenant.json.error.code, "FORBIDDEN");

  const crossTenant = await decide(
    server,
    approval.id,
    approval.payload_hash,
    "approve",
    authHeaders({ "x-tenant-id": OTHER_TENANT }),
  );
  assert.equal(crossTenant.res.status, 403);
  assert.equal(crossTenant.json.error.code, "FORBIDDEN");

  // Failed attempts leave the approval pending.
  assert.equal((await getApprovalRequestById(server.db, TENANT, approval.id))?.status, "pending");
});
