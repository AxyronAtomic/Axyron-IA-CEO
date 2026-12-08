import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createSqliteDb, runSqliteMigrations, getSqliteMigrations } from "../src/index.ts";
import { createTenant } from "../src/repos/tenants.ts";
import { enqueueOutboxEvent } from "../src/repos/outbox.ts";
import {
  createDbOutboxWorkerStore,
  claimPendingOutboxEvents,
  markOutboxEventDone,
  markOutboxEventFailed,
  heartbeatOutboxEvents,
  isOutboxEventProcessed,
  getOutboxWorkerEventById,
} from "../src/repos/outbox-worker.ts";
import {
  insertApprovalRequest,
  getApprovalRequestById,
  listApprovalRequests,
  saveApprovalDecisionAndUpdateRequest,
  listApprovalDecisionsByRequest,
} from "../src/repos/approvals.ts";

function tmpDb() {
  const dir = mkdtempSync(join(tmpdir(), "axyron-db-"));
  return { dir, path: join(dir, "test.db") };
}

test("approval requests/decisions are tenant-scoped and decisions are append-only", async (t) => {
  const tmp = tmpDb();
  const db = await createSqliteDb({ path: tmp.path });
  t.after(async () => { await db.close(); rmSync(tmp.dir, { recursive: true, force: true }); });
  await runSqliteMigrations(db, getSqliteMigrations());
  await createTenant(db, { id: "t1", name: "T1" });
  await createTenant(db, { id: "t2", name: "T2" });

  const req = await insertApprovalRequest(db, {
    id: "apr_1",
    tenantId: "t1",
    subjectType: "goal",
    subjectId: "goal_1",
    actionType: "goal.execute",
    payloadHash: "hash_1",
    payload: { x: 1 },
    riskLevel: "high",
    requestedBy: "user_1",
  });
  assert.equal(req.status, "pending");
  assert.equal(req.tenant_id, "t1");

  // tenant isolation
  assert.equal(await getApprovalRequestById(db, "t2", "apr_1"), null);
  assert.equal((await listApprovalRequests(db, { tenantId: "t2" })).length, 0);
  assert.equal((await listApprovalRequests(db, { tenantId: "t1" })).length, 1);

  const saved = await saveApprovalDecisionAndUpdateRequest(db, {
    tenantId: "t1",
    requestId: "apr_1",
    nextStatus: "approved",
    decision: {
      id: "apd_1",
      tenantId: "t1",
      approvalRequestId: "apr_1",
      actorId: "admin_1",
      decision: "approve",
      reason: "ok",
      payloadHash: "hash_1",
    },
  });
  assert.equal(saved.request.status, "approved");
  assert.equal(saved.decision.decision, "approve");

  const decisions = await listApprovalDecisionsByRequest(db, { tenantId: "t1", approvalRequestId: "apr_1" });
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].payload_hash, "hash_1");

  // append-only trigger
  await assert.rejects(() => db.exec("UPDATE approval_decisions SET reason='tampered' WHERE id='apd_1'"), /append-only/i);

  // cross-tenant save should not touch t1
  await assert.rejects(() => saveApprovalDecisionAndUpdateRequest(db, {
    tenantId: "t2",
    requestId: "apr_1",
    nextStatus: "rejected",
    decision: { id: "apd_2", tenantId: "t2", approvalRequestId: "apr_1", actorId: "x", decision: "reject", payloadHash: "hash_1" },
  }));
  assert.equal((await getApprovalRequestById(db, "t1", "apr_1"))?.status, "approved");
});

test("outbox worker store supports claim/heartbeat/fail-retry/dead-letter/done/idempotency (tenant scoped)", async (t) => {
  const tmp = tmpDb();
  const db = await createSqliteDb({ path: tmp.path });
  t.after(async () => { await db.close(); rmSync(tmp.dir, { recursive: true, force: true }); });
  await runSqliteMigrations(db, getSqliteMigrations());
  await createTenant(db, { id: "t1", name: "T1" });
  await createTenant(db, { id: "t2", name: "T2" });

  const t0 = new Date("2026-01-01T00:00:00.000Z");
  await enqueueOutboxEvent(db, {
    id: "evt_1",
    tenantId: "t1",
    eventType: "goal.created",
    producer: "test",
    correlationId: "corr_1",
    idempotencyKey: "idem_1",
    subjectType: "goal",
    subjectId: "goal_1",
    payload: { a: 1 },
    availableAt: t0.toISOString(),
  });
  await enqueueOutboxEvent(db, {
    id: "evt_2",
    tenantId: "t2",
    eventType: "goal.created",
    producer: "test",
    correlationId: "corr_2",
    idempotencyKey: "idem_2",
    subjectType: "goal",
    subjectId: "goal_2",
    payload: { b: 2 },
    availableAt: t0.toISOString(),
  });

  const storeT1 = createDbOutboxWorkerStore(db, { tenantId: "t1" });

  const claimed = await storeT1.claimPending({ workerId: "w1", limit: 10, leaseMs: 30_000, now: t0 });
  assert.equal(claimed.length, 1);
  assert.equal(claimed[0].id, "evt_1");
  assert.equal(claimed[0].eventId, "evt_1");
  assert.equal(claimed[0].status, "processing");
  assert.equal(claimed[0].attempts, 1);
  assert.equal(claimed[0].lockedBy, "w1");

  // heartbeat renews lease (locked_at moves forward)
  const hbAt = new Date("2026-01-01T00:00:10.000Z");
  await heartbeatOutboxEvents(db, { workerId: "w1", leaseMs: 30_000, now: hbAt, tenantId: "t1" });
  const afterHb = await getOutboxWorkerEventById(db, "evt_1", "t1");
  assert.equal(afterHb?.lockedBy, "w1");
  assert.equal(afterHb?.lockedAt?.toISOString(), hbAt.toISOString());

  // retryable failure
  const next = new Date("2026-01-01T00:05:00.000Z");
  await markOutboxEventFailed(db, { id: "evt_1", workerId: "w1", now: hbAt, error: "boom", deadLetter: false, nextAvailableAt: next, tenantId: "t1" });
  const failed = await getOutboxWorkerEventById(db, "evt_1", "t1");
  assert.equal(failed?.status, "failed");
  assert.equal(failed?.lastError, "boom");
  assert.equal(failed?.availableAt.toISOString(), next.toISOString());
  assert.equal(failed?.lockedBy, null);

  // not claimable before nextAvailableAt
  const tooEarly = await claimPendingOutboxEvents(db, { workerId: "w1", limit: 10, leaseMs: 30_000, now: new Date("2026-01-01T00:04:00.000Z"), tenantId: "t1" });
  assert.equal(tooEarly.length, 0);

  // claim again then dead-letter
  const claimed2 = await claimPendingOutboxEvents(db, { workerId: "w2", limit: 10, leaseMs: 30_000, now: next, tenantId: "t1" });
  assert.equal(claimed2.length, 1);
  assert.equal(claimed2[0].attempts, 2);
  await markOutboxEventFailed(db, { id: "evt_1", workerId: "w2", now: next, error: "boom2", deadLetter: true, nextAvailableAt: next, tenantId: "t1" });
  const dead = await getOutboxWorkerEventById(db, "evt_1", "t1");
  assert.equal(dead?.status, "dead_letter");
  assert.equal(dead?.lastError, "boom2");

  // event 2 (other tenant) still untouched and can be completed
  const claimedT2 = await claimPendingOutboxEvents(db, { workerId: "w3", limit: 10, leaseMs: 30_000, now: t0, tenantId: "t2" });
  assert.equal(claimedT2.length, 1);
  assert.equal(claimedT2[0].eventId, "evt_2");
  assert.equal(await isOutboxEventProcessed(db, "evt_2", "t2"), false);
  await markOutboxEventDone(db, { id: "evt_2", workerId: "w3", now: t0, tenantId: "t2" });
  assert.equal(await isOutboxEventProcessed(db, "evt_2", "t2"), true);
  const done = await getOutboxWorkerEventById(db, "evt_2", "t2");
  assert.equal(done?.status, "done");

  // store adapter idempotency: markDone is safe to call again on published record
  await storeT1.markDone({ id: "evt_2", workerId: "w3", now: t0 }); // no-op-ish for already published; different tenant store but id scoped in table
  assert.equal(await isOutboxEventProcessed(db, "evt_2", "t2"), true);
  assert.equal(await storeT1.isEventProcessed("evt_1"), false);
});
