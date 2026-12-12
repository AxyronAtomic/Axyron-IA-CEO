/**
 * Worker registry (Carrera 03, 3b): registration, heartbeat, stale reaper and
 * tenant scoping over the real SQLite schema.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createSqliteDb, runSqliteMigrations, getSqliteMigrations } from "../src/index.ts";
import { createTenant } from "../src/repos/tenants.ts";
import {
  getWorker,
  heartbeatWorker,
  listWorkers,
  markStaleWorkers,
  registerWorker,
  setWorkerStatus,
} from "../src/repos/worker-registry.ts";

test("worker registry: register, heartbeat, stale reaper and tenant scope", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "axyron-wreg-"));
  const db = await createSqliteDb({ path: join(dir, "test.db") });
  t.after(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await runSqliteMigrations(db, getSqliteMigrations());

  await createTenant(db, { id: "tenant_a", name: "Tenant A" });
  await createTenant(db, { id: "tenant_b", name: "Tenant B" });

  const registered = await registerWorker(db, {
    id: "wreg_1",
    tenantId: "tenant_a",
    workerId: "worker_1",
    capabilities: ["goal.evaluate"],
    metadata: { service: "test" },
    now: "2026-01-01T00:00:00.000Z",
  });
  assert.equal(registered.status, "healthy");
  assert.equal(registered.tenant_id, "tenant_a");
  assert.deepEqual(registered.capabilities, ["goal.evaluate"]);
  assert.equal((await getWorker(db, "tenant_b", "worker_1")), null);

  // Heartbeat renews the timestamp.
  assert.equal(
    await heartbeatWorker(db, { tenantId: "tenant_a", workerId: "worker_1", now: "2026-01-01T00:05:00.000Z" }),
    true,
  );
  assert.equal((await getWorker(db, "tenant_a", "worker_1"))?.last_heartbeat_at, "2026-01-01T00:05:00.000Z");

  // Reaper marks stale after the threshold, only in the scoped tenant.
  const stale = await markStaleWorkers(db, {
    staleAfterMs: 60_000,
    now: new Date("2026-01-01T00:06:30.000Z"),
    tenantId: "tenant_b",
  });
  assert.equal(stale, 0);
  const staleAll = await markStaleWorkers(db, {
    staleAfterMs: 60_000,
    now: new Date("2026-01-01T00:06:30.000Z"),
  });
  assert.equal(staleAll, 1);
  assert.equal((await getWorker(db, "tenant_a", "worker_1"))?.status, "stale");
  assert.equal((await listWorkers(db, "tenant_a", "stale")).length, 1);

  // Re-registration revives the worker; explicit status transitions work.
  await registerWorker(db, { id: "wreg_2", tenantId: "tenant_a", workerId: "worker_1", now: "2026-01-01T00:07:00.000Z" });
  assert.equal((await getWorker(db, "tenant_a", "worker_1"))?.status, "healthy");
  assert.equal(await setWorkerStatus(db, { tenantId: "tenant_a", workerId: "worker_1", status: "draining" }), true);
  assert.equal((await getWorker(db, "tenant_a", "worker_1"))?.status, "draining");
  assert.equal(await setWorkerStatus(db, { tenantId: "tenant_b", workerId: "worker_1", status: "stopped" }), false);
});
