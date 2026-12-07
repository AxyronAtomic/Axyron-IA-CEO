import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createSqliteDb, runSqliteMigrations, getSqliteMigrations } from "../src/index.ts";
import { createTenant, getTenantById } from "../src/repos/tenants.ts";
import { createGoal, getGoalById, listGoalsByTenant } from "../src/repos/goals.ts";
import { createPlan } from "../src/repos/plans.ts";
import { createTask, getTaskById, listTasksByTenant } from "../src/repos/tasks.ts";
import { insertAuditEvent } from "../src/repos/audit.ts";

function makeTempDbPath(): { dir: string; path: string } {
  const dir = mkdtempSync(join(tmpdir(), "axyron-db-"));
  return { dir, path: join(dir, "test.db") };
}

test("sqlite migration + tenant-scoped repos + audit append-only", async (t) => {
  const tmp = makeTempDbPath();
  const db = await createSqliteDb({ path: tmp.path });
  t.after(async () => {
    await db.close();
    rmSync(tmp.dir, { recursive: true, force: true });
  });

  const migrationResult = await runSqliteMigrations(db, getSqliteMigrations());
  assert.ok(migrationResult.applied.includes("001_init"));

  const tenantA = await createTenant(db, { id: "tenant_a", name: "Tenant A" });
  const tenantB = await createTenant(db, { id: "tenant_b", name: "Tenant B" });
  assert.equal(tenantA.id, "tenant_a");
  assert.equal((await getTenantById(db, "tenant_b"))?.name, "Tenant B");

  const goal = await createGoal(db, {
    id: "goal_1",
    tenantId: tenantA.id,
    title: "Bootstrap MVP",
    objective: "Validate vertical slice",
    successCriteria: [{ id: "c1", type: "manual_attestation", description: "ok", required: true }],
  });
  assert.equal(goal.tenant_id, tenantA.id);

  const plan = await createPlan(db, {
    id: "plan_1",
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
    id: "task_1",
    tenantId: tenantA.id,
    goalId: goal.id,
    planId: plan.id,
    title: "Create API health endpoint",
    type: "analysis",
    status: "pending",
    idempotencyKey: "idem-task-1",
  });
  assert.equal(task.tenant_id, tenantA.id);
  assert.equal(task.goal_id, goal.id);

  // Tenant-scoped reads
  assert.equal((await getGoalById(db, tenantA.id, goal.id))?.id, "goal_1");
  assert.equal(await getGoalById(db, tenantB.id, goal.id), null);
  assert.equal((await listGoalsByTenant(db, tenantA.id)).length, 1);
  assert.equal((await listGoalsByTenant(db, tenantB.id)).length, 0);

  assert.equal((await getTaskById(db, tenantA.id, task.id))?.id, "task_1");
  assert.equal(await getTaskById(db, tenantB.id, task.id), null);
  assert.equal((await listTasksByTenant(db, tenantA.id)).length, 1);
  assert.equal((await listTasksByTenant(db, tenantB.id)).length, 0);

  // Append-only audit_events
  const audit = await insertAuditEvent(db, {
    id: "audit_1",
    tenantId: tenantA.id,
    actorType: "system",
    actorId: "test",
    action: "goal.created",
    targetType: "goal",
    targetId: goal.id,
    authorization: "allow",
    outcome: "success",
    correlationId: "corr_1",
    payload: { ok: true },
  });
  assert.equal(audit.id, "audit_1");

  await assert.rejects(
    () => db.exec("UPDATE audit_events SET action = 'tampered' WHERE id = 'audit_1'"),
    /append-only/i,
  );
  await assert.rejects(
    () => db.exec("DELETE FROM audit_events WHERE id = 'audit_1'"),
    /append-only/i,
  );

  const rows = await db.query<{ action: string }>("SELECT action FROM audit_events WHERE id = 'audit_1'");
  assert.equal(rows.rows[0]?.action, "goal.created");
});
