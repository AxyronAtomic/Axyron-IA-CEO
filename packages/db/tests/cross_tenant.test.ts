/**
 * Cross-tenant invariants (C02, D-03): every repo access is tenant scoped, for
 * reads and writes, across goals, plans, tasks, evidence, audit and outbox.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createSqliteDb, runSqliteMigrations, getSqliteMigrations } from "../src/index.ts";
import { createTenant } from "../src/repos/tenants.ts";
import { createGoal, getGoalById, listGoalsByTenant, updateGoalStatus } from "../src/repos/goals.ts";
import { createPlan, getPlanById, listPlansByGoal } from "../src/repos/plans.ts";
import { createTask, getTaskById, listTasksByGoal, updateTaskStatus } from "../src/repos/tasks.ts";
import { insertEvidence, listEvidenceBySubject } from "../src/repos/evidence.ts";
import { insertAuditEvent, listAuditEventsByTenant } from "../src/repos/audit.ts";
import { enqueueOutboxEvent } from "../src/repos/outbox.ts";
import { claimPendingOutboxEvents } from "../src/repos/outbox-worker.ts";

test("cross-tenant invariants: reads and writes are tenant scoped", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "axyron-cross-"));
  const db = await createSqliteDb({ path: join(dir, "test.db") });
  t.after(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await runSqliteMigrations(db, getSqliteMigrations());

  await createTenant(db, { id: "tenant_a", name: "Tenant A" });
  await createTenant(db, { id: "tenant_b", name: "Tenant B" });

  await createGoal(db, {
    id: "goal_a",
    tenantId: "tenant_a",
    title: "A goal",
    objective: "tenant A only",
    status: "planned",
    successCriteria: [{ id: "c1", type: "manual_attestation", description: "x", required: true }],
  });
  await createPlan(db, {
    id: "plan_a",
    tenantId: "tenant_a",
    goalId: "goal_a",
    version: 1,
    status: "active",
    trigger: "initial",
    rationale: "A plan",
    createdByType: "system",
    createdById: "test",
  });
  await createTask(db, {
    id: "task_a",
    tenantId: "tenant_a",
    goalId: "goal_a",
    planId: "plan_a",
    title: "A task",
    status: "pending",
    idempotencyKey: "task:task_a",
  });
  await insertEvidence(db, {
    id: "evd_a",
    tenantId: "tenant_a",
    subjectType: "task",
    subjectId: "task_a",
    kind: "manual_attestation",
    uriRef: "artifact://a/1",
    contentHash: "sha256:a1",
    producerType: "human",
    producerId: "user_a",
  });
  await insertAuditEvent(db, {
    id: "audit_a",
    tenantId: "tenant_a",
    actorType: "human",
    actorId: "user_a",
    action: "created",
    targetType: "goal",
    targetId: "goal_a",
    authorization: "allow",
    outcome: "success",
    correlationId: "corr_a",
  });
  await enqueueOutboxEvent(db, {
    id: "evt_a",
    tenantId: "tenant_a",
    eventType: "axyron.goal.created.v1",
    producer: "test",
    correlationId: "corr_a",
    idempotencyKey: "evt_a",
    subjectType: "goal",
    subjectId: "goal_a",
    payload: {},
    availableAt: new Date(0).toISOString(),
  });

  // Reads from tenant B never see tenant A rows.
  assert.equal(await getGoalById(db, "tenant_b", "goal_a"), null);
  assert.equal(await getPlanById(db, "tenant_b", "plan_a"), null);
  assert.equal(await getTaskById(db, "tenant_b", "task_a"), null);
  assert.deepEqual(await listGoalsByTenant(db, "tenant_b"), []);
  assert.deepEqual(await listPlansByGoal(db, "tenant_b", "goal_a"), []);
  assert.deepEqual(await listTasksByGoal(db, "tenant_b", "goal_a"), []);
  assert.deepEqual(await listEvidenceBySubject(db, "tenant_b", "task", "task_a"), []);
  assert.deepEqual(await listAuditEventsByTenant(db, "tenant_b"), []);
  assert.deepEqual(await claimPendingOutboxEvents(db, { workerId: "w_b", limit: 10, leaseMs: 1000, now: new Date(), tenantId: "tenant_b" }), []);

  // Writes from tenant B cannot mutate tenant A rows.
  assert.equal(await updateGoalStatus(db, "tenant_b", "goal_a", "cancelled"), null);
  await updateTaskStatus(db, "tenant_b", "task_a", "cancelled");
  assert.equal((await getGoalById(db, "tenant_a", "goal_a"))?.status, "planned");
  assert.equal((await getTaskById(db, "tenant_a", "task_a"))?.status, "pending");

  // The owner tenant still sees its own data.
  assert.equal((await getGoalById(db, "tenant_a", "goal_a"))?.id, "goal_a");
  assert.equal((await listAuditEventsByTenant(db, "tenant_a")).length, 1);
});
