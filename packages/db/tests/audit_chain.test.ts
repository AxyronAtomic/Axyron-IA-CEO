/**
 * Audit hash chain (C02, U-03): each event links to the previous event of the
 * same tenant and carries its own hash, making silent tampering detectable.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createSqliteDb, runSqliteMigrations, getSqliteMigrations } from "../src/index.ts";
import { insertAuditEvent, listAuditEventsByTenant } from "../src/repos/audit.ts";

test("audit events form a tamper-evident hash chain per tenant", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "axyron-audit-"));
  const db = await createSqliteDb({ path: join(dir, "test.db") });
  t.after(async () => {
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await runSqliteMigrations(db, getSqliteMigrations());

  const base = {
    actorType: "human",
    actorId: "user_1",
    action: "created",
    targetType: "goal",
    targetId: "goal_1",
    authorization: "allow" as const,
    outcome: "success" as const,
    correlationId: "corr_1",
  };

  const first = await insertAuditEvent(db, { ...base, id: "audit_1", tenantId: "tenant_x", occurredAt: "2026-01-01T00:00:00.000Z" });
  const second = await insertAuditEvent(db, { ...base, id: "audit_2", tenantId: "tenant_x", occurredAt: "2026-01-01T00:00:01.000Z" });
  const third = await insertAuditEvent(db, { ...base, id: "audit_3", tenantId: "tenant_x", occurredAt: "2026-01-01T00:00:02.000Z" });

  assert.equal(first.prev_hash, null);
  assert.match(first.event_hash ?? "", /^[a-f0-9]{64}$/);
  assert.equal(second.prev_hash, first.event_hash);
  assert.equal(third.prev_hash, second.event_hash);
  assert.notEqual(first.event_hash, second.event_hash);

  // Another tenant starts its own chain.
  const other = await insertAuditEvent(db, { ...base, id: "audit_other", tenantId: "tenant_y" });
  assert.equal(other.prev_hash, null);
  assert.match(other.event_hash ?? "", /^[a-f0-9]{64}$/);

  const rows = await listAuditEventsByTenant(db, "tenant_x");
  assert.equal(rows.length, 3);
});
