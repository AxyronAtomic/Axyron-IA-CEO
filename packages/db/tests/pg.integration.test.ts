import test from "node:test";
import assert from "node:assert/strict";

import {
  PgDb,
  migrateDb,
  getPgMigrations,
  createTenant,
  getTenantById,
  createGoal,
  getGoalById,
  listGoalsByTenant,
  updateGoalStatus,
  createPlan,
  getPlanById,
  createTask,
  getTaskById,
  listTasksByTenant,
  updateTaskStatus,
  insertAuditEvent,
  getAuditEventById,
  listAuditEventsByTenant,
  enqueueOutboxEvent,
  claimPendingOutboxEvents,
  markOutboxEventDone,
  getOutboxWorkerEventById,
} from "../src/index.ts";

const PG_URL = process.env["AXYRON_TEST_PG_URL"];

test("pg integration", { skip: PG_URL ? false : "AXYRON_TEST_PG_URL not set" }, async (t) => {
  const url = PG_URL;
  assert.ok(url, "AXYRON_TEST_PG_URL must be set to run the PostgreSQL integration test");

  const db = await PgDb.create({ connectionString: url });
  t.after(async () => {
    await db.close();
  });

  // Clean schema at the start so runs are idempotent against a reused database.
  await db.exec("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");

  assert.deepEqual(
    getPgMigrations().map((m) => m.id),
    ["001_init", "002_idempotency", "003_outbox_worker", "004_worker_registry"],
  );
  const migrationResult = await migrateDb(db);
  assert.deepEqual(migrationResult.applied, ["001_init", "002_idempotency", "003_outbox_worker", "004_worker_registry"]);
  assert.deepEqual(migrationResult.alreadyApplied, []);

  // Second run is a no-op (schema_migrations bookkeeping works on PG).
  const secondRun = await migrateDb(db);
  assert.deepEqual(secondRun.applied, []);
  assert.ok(secondRun.alreadyApplied.includes("001_init"));

  // Bootstrap: tenant + user + membership.
  const tenantA = await createTenant(db, { id: "tenant_pg_a", name: "PG Tenant A" });
  const tenantB = await createTenant(db, { id: "tenant_pg_b", name: "PG Tenant B" });
  assert.equal((await getTenantById(db, tenantA.id))?.name, "PG Tenant A");
  assert.equal((await getTenantById(db, tenantB.id))?.name, "PG Tenant B");

  const now = new Date().toISOString();
  await db.query(
    "INSERT INTO users (id, email, display_name, password_hash, status, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
    ["user_pg_1", "pg-user-1@example.test", "PG User 1", null, "active", now],
  );
  await db.query(
    "INSERT INTO memberships (id, tenant_id, user_id, role, status, created_at) VALUES ($1, $2, $3, $4, $5, $6)",
    ["membership_pg_1", tenantA.id, "user_pg_1", "owner", "active", now],
  );
  const membership = await db.query<{ tenant_id: string; role: string }>(
    "SELECT tenant_id, role FROM memberships WHERE user_id = $1",
    ["user_pg_1"],
  );
  assert.equal(membership.rows.length, 1);
  assert.equal(membership.rows[0]?.tenant_id, tenantA.id);
  assert.equal(membership.rows[0]?.role, "owner");

  // Goal -> plan -> task through the real PG adapter.
  const goal = await createGoal(db, {
    id: "goal_pg_1",
    tenantId: tenantA.id,
    title: "PG integration goal",
    objective: "Exercise the real PG adapter",
    successCriteria: [{ id: "c1", type: "manual_attestation", description: "ok", required: true }],
    requestedBy: "user_pg_1",
  });
  assert.equal(goal.tenant_id, tenantA.id);

  const plan = await createPlan(db, {
    id: "plan_pg_1",
    tenantId: tenantA.id,
    goalId: goal.id,
    version: 1,
    status: "active",
    trigger: "initial",
    rationale: "Initial plan",
    createdByType: "system",
    createdById: "bootstrap",
  });
  assert.equal(plan.goal_id, goal.id);

  const task = await createTask(db, {
    id: "task_pg_1",
    tenantId: tenantA.id,
    goalId: goal.id,
    planId: plan.id,
    title: "Exercise PG adapter",
    type: "analysis",
    status: "pending",
    idempotencyKey: "idem-task-pg-1",
  });
  assert.equal(task.tenant_id, tenantA.id);
  assert.equal(task.goal_id, goal.id);

  // Tenant-scoped reads.
  assert.equal((await getGoalById(db, tenantA.id, goal.id))?.id, goal.id);
  assert.equal(await getGoalById(db, tenantB.id, goal.id), null);
  assert.equal((await listGoalsByTenant(db, tenantA.id)).length, 1);
  assert.equal((await listGoalsByTenant(db, tenantB.id)).length, 0);
  assert.equal((await getPlanById(db, tenantA.id, plan.id))?.id, plan.id);
  assert.equal(await getPlanById(db, tenantB.id, plan.id), null);
  assert.equal((await getTaskById(db, tenantA.id, task.id))?.id, task.id);
  assert.equal(await getTaskById(db, tenantB.id, task.id), null);
  assert.equal((await listTasksByTenant(db, tenantA.id)).length, 1);
  assert.equal((await listTasksByTenant(db, tenantB.id)).length, 0);

  // UPDATEs are tenant-scoped.
  const updatedTask = await updateTaskStatus(db, tenantA.id, task.id, "running");
  assert.equal(updatedTask?.status, "running");
  assert.equal(await updateTaskStatus(db, tenantB.id, task.id, "failed"), null);
  assert.equal((await getTaskById(db, tenantA.id, task.id))?.status, "running");
  const updatedGoal = await updateGoalStatus(db, tenantA.id, goal.id, "in_progress");
  assert.equal(updatedGoal?.status, "in_progress");

  // Audit append-only: insert + read, mutation rejected by trigger.
  const audit = await insertAuditEvent(db, {
    id: "audit_pg_1",
    tenantId: tenantA.id,
    actorType: "system",
    actorId: "pg-test",
    action: "goal.created",
    targetType: "goal",
    targetId: goal.id,
    authorization: "allow",
    outcome: "success",
    correlationId: "corr_pg_1",
    payload: { ok: true },
  });
  assert.equal(audit.id, "audit_pg_1");
  assert.equal((await getAuditEventById(db, "audit_pg_1"))?.action, "goal.created");
  assert.equal((await listAuditEventsByTenant(db, tenantA.id)).length, 1);
  assert.equal((await listAuditEventsByTenant(db, tenantB.id)).length, 0);

  await assert.rejects(
    () => db.exec("UPDATE audit_events SET action = 'tampered' WHERE id = 'audit_pg_1'"),
    /append-only/i,
  );
  await assert.rejects(
    () => db.exec("DELETE FROM audit_events WHERE id = 'audit_pg_1'"),
    /append-only/i,
  );

  // Outbox: insert + claim by the outbox worker + mark done.
  const outbox = await enqueueOutboxEvent(db, {
    id: "outbox_pg_1",
    tenantId: tenantA.id,
    eventType: "goal.created",
    producer: "pg-test",
    correlationId: "corr_pg_1",
    idempotencyKey: "idem-outbox-pg-1",
    subjectType: "goal",
    subjectId: goal.id,
    payload: { ok: true },
  });
  assert.equal(outbox.status, "pending");

  const claimed = await claimPendingOutboxEvents(db, {
    workerId: "worker_pg_1",
    limit: 10,
    leaseMs: 30_000,
    now: new Date(),
    tenantId: tenantA.id,
  });
  assert.equal(claimed.length, 1);
  assert.equal(claimed[0]?.id, "outbox_pg_1");
  assert.equal(claimed[0]?.status, "processing");
  assert.equal(claimed[0]?.attempts, 1);

  await markOutboxEventDone(db, {
    id: "outbox_pg_1",
    workerId: "worker_pg_1",
    now: new Date(),
    tenantId: tenantA.id,
  });
  assert.equal((await getOutboxWorkerEventById(db, "outbox_pg_1", tenantA.id))?.status, "done");
  assert.equal(await getOutboxWorkerEventById(db, "outbox_pg_1", tenantB.id), null);
});
