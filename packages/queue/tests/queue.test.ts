import test from "node:test";
import assert from "node:assert/strict";

import {
  OutboxDispatcher,
  WorkerRuntime,
  type ClaimPendingParams,
  type HeartbeatParams,
  type JobHandler,
  type MarkDoneParams,
  type MarkFailedParams,
  type OutboxRecord,
  type OutboxStore,
} from "../src/index.ts";

type TestPayload = { n?: number; msg?: string };

class InMemoryOutboxStore implements OutboxStore<TestPayload> {
  readonly records: OutboxRecord<TestPayload>[] = [];
  readonly heartbeats: HeartbeatParams[] = [];
  private seq = 0;

  enqueue(input: {
    eventId: string;
    eventType: string;
    payload: TestPayload;
    maxAttempts?: number;
    availableAt?: Date;
    now?: Date;
  }): OutboxRecord<TestPayload> {
    const now = input.now ?? new Date("2026-01-01T00:00:00Z");
    const rec: OutboxRecord<TestPayload> = {
      id: `outbox_${++this.seq}`,
      eventId: input.eventId,
      eventType: input.eventType,
      payload: input.payload,
      status: "pending",
      attempts: 0,
      maxAttempts: input.maxAttempts ?? 3,
      availableAt: input.availableAt ?? now,
      lockedAt: null,
      lockedBy: null,
      lastError: null,
      createdAt: now,
      updatedAt: now,
    };
    this.records.push(rec);
    return rec;
  }

  async claimPending(params: ClaimPendingParams): Promise<OutboxRecord<TestPayload>[]> {
    const claimed: OutboxRecord<TestPayload>[] = [];
    for (const rec of this.records) {
      if (claimed.length >= params.limit) break;
      const leaseExpired =
        rec.status === "processing" &&
        rec.lockedAt !== null &&
        rec.lockedAt.getTime() + params.leaseMs <= params.now.getTime();
      const dispatchable =
        (rec.status === "pending" && rec.availableAt.getTime() <= params.now.getTime()) || leaseExpired;
      if (!dispatchable) continue;

      rec.status = "processing";
      rec.lockedAt = params.now;
      rec.lockedBy = params.workerId;
      rec.attempts += 1;
      rec.updatedAt = params.now;
      claimed.push(structuredClone(rec));
    }
    return claimed;
  }

  async markDone(params: MarkDoneParams): Promise<void> {
    const rec = this.records.find((r) => r.id === params.id);
    if (!rec) throw new Error(`record not found: ${params.id}`);
    // Idempotent: only owning worker or already done can mark done.
    if (rec.status === "done") return;
    if (rec.lockedBy !== params.workerId) throw new Error(`lease not owned by worker: ${params.workerId}`);
    rec.status = "done";
    rec.lockedAt = null;
    rec.lockedBy = null;
    rec.updatedAt = params.now;
    rec.lastError = null;
  }

  async markFailed(params: MarkFailedParams): Promise<void> {
    const rec = this.records.find((r) => r.id === params.id);
    if (!rec) throw new Error(`record not found: ${params.id}`);
    if (rec.lockedBy !== params.workerId) throw new Error(`lease not owned by worker: ${params.workerId}`);
    rec.lastError = params.error;
    rec.lockedAt = null;
    rec.lockedBy = null;
    rec.updatedAt = params.now;
    if (params.deadLetter) {
      rec.status = "dead_letter";
    } else {
      rec.status = "pending";
      rec.availableAt = params.nextAvailableAt;
    }
  }

  async heartbeat(params: HeartbeatParams): Promise<void> {
    this.heartbeats.push({ ...params, ids: params.ids ? [...params.ids] : undefined });
    for (const rec of this.records) {
      if (rec.status !== "processing") continue;
      if (rec.lockedBy !== params.workerId) continue;
      if (params.ids && !params.ids.includes(rec.id)) continue;
      rec.lockedAt = params.now;
      rec.updatedAt = params.now;
    }
  }

  async isEventProcessed(eventId: string): Promise<boolean> {
    return this.records.some((r) => r.eventId === eventId && r.status === "done");
  }
}

function makeHandler(
  eventType: string,
  fn: (record: OutboxRecord<TestPayload>) => Promise<void> | void,
): JobHandler<TestPayload> {
  return {
    eventType,
    async handle(record) {
      await fn(record);
    },
  };
}

test("dispatcher routes by event_type and marks records done", async () => {
  const store = new InMemoryOutboxStore();
  store.enqueue({ eventId: "evt_1", eventType: "goal.created", payload: { n: 1 } });
  store.enqueue({ eventId: "evt_2", eventType: "plan.created", payload: { n: 2 } });

  const seen: string[] = [];
  const dispatcher = new OutboxDispatcher({
    store,
    workerId: "w1",
    handlers: [
      makeHandler("goal.created", (r) => {
        seen.push(`goal:${r.eventId}:${(r.payload as TestPayload).n}`);
      }),
      makeHandler("plan.created", (r) => {
        seen.push(`plan:${r.eventId}:${(r.payload as TestPayload).n}`);
      }),
    ],
    now: () => new Date("2026-01-01T00:00:00Z"),
  });

  const result = await dispatcher.dispatchOnce();
  assert.deepEqual(result, { claimed: 2, succeeded: 2, failed: 0, deadLettered: 0, skippedIdempotent: 0 });
  assert.deepEqual(seen, ["goal:evt_1:1", "plan:evt_2:2"]);
  assert.deepEqual(store.records.map((r) => r.status), ["done", "done"]);
});

test("retries with backoff then dead-letters after maxAttempts (at-least-once)", async () => {
  const store = new InMemoryOutboxStore();
  store.enqueue({ eventId: "evt_retry", eventType: "task.run", payload: { msg: "hi" }, maxAttempts: 2 });

  let attemptsSeen = 0;
  let now = new Date("2026-01-01T00:00:00Z");
  const dispatcher = new OutboxDispatcher({
    store,
    workerId: "w1",
    handlers: [
      makeHandler("task.run", () => {
        attemptsSeen += 1;
        throw new Error("boom");
      }),
    ],
    baseBackoffMs: 100,
    maxBackoffMs: 1000,
    now: () => now,
  });

  // First attempt fails -> retry scheduled (pending) with backoff.
  const r1 = await dispatcher.dispatchOnce();
  assert.deepEqual(r1, { claimed: 1, succeeded: 0, failed: 1, deadLettered: 0, skippedIdempotent: 0 });
  assert.equal(attemptsSeen, 1);
  assert.equal(store.records[0]?.status, "pending");
  assert.equal(store.records[0]?.attempts, 1);
  assert.equal(store.records[0]?.lastError, "boom");
  const next = store.records[0]!.availableAt.getTime();
  assert.equal(next, new Date("2026-01-01T00:00:00.100Z").getTime());

  // Too early: not claimable.
  now = new Date("2026-01-01T00:00:00.050Z");
  const rEarly = await dispatcher.dispatchOnce();
  assert.equal(rEarly.claimed, 0);
  assert.equal(attemptsSeen, 1);

  // After backoff: claimed again and dead-lettered on 2nd (maxAttempts=2) failure.
  now = new Date("2026-01-01T00:00:00.100Z");
  const r2 = await dispatcher.dispatchOnce();
  assert.deepEqual(r2, { claimed: 1, succeeded: 0, failed: 0, deadLettered: 1, skippedIdempotent: 0 });
  assert.equal(attemptsSeen, 2);
  assert.equal(store.records[0]?.status, "dead_letter");
  assert.equal(store.records[0]?.attempts, 2);
  assert.equal(store.records[0]?.lastError, "boom");
});

test("idempotency by event_id skips duplicate records already processed", async () => {
  const store = new InMemoryOutboxStore();
  // Two outbox rows for the same business event (duplicate delivery into outbox).
  store.enqueue({ eventId: "evt_same", eventType: "goal.created", payload: { n: 1 } });
  store.enqueue({ eventId: "evt_same", eventType: "goal.created", payload: { n: 1 } });

  let handled = 0;
  const dispatcher = new OutboxDispatcher({
    store,
    workerId: "w1",
    handlers: [
      makeHandler("goal.created", () => {
        handled += 1;
      }),
    ],
    now: () => new Date("2026-01-01T00:00:00Z"),
  });

  const r1 = await dispatcher.dispatchOnce();
  assert.equal(handled, 1);
  assert.equal(r1.succeeded, 1);
  assert.equal(r1.skippedIdempotent, 1);
  assert.deepEqual(store.records.map((r) => r.status), ["done", "done"]);
});

test("worker runtime polls, heartbeats, and stops gracefully", async () => {
  const store = new InMemoryOutboxStore();
  store.enqueue({ eventId: "evt_w1", eventType: "work", payload: { n: 1 } });

  let handled = 0;
  let nowMs = Date.parse("2026-01-01T00:00:00Z");
  const sleepCalls: number[] = [];

  const worker = new WorkerRuntime({
    store,
    handlers: [
      makeHandler("work", async () => {
        handled += 1;
        // Simulate work so heartbeat interval has a chance in real time; we trigger manually below.
      }),
    ],
    workerId: "worker_test",
    pollIntervalMs: 10,
    heartbeatIntervalMs: 5,
    leaseMs: 1000,
    baseBackoffMs: 10,
    maxBackoffMs: 100,
    now: () => new Date(nowMs),
    sleep: async (ms) => {
      sleepCalls.push(ms);
      // Fast deterministic sleep.
      await new Promise((resolve) => setTimeout(resolve, 1));
    },
  });

  worker.start();
  assert.equal(worker.isRunning(), true);

  // Wait until the record is processed.
  const deadline = Date.now() + 1000;
  while (handled < 1 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }

  await worker.stop();
  assert.equal(worker.isRunning(), false);
  assert.equal(handled, 1);
  assert.equal(store.records[0]?.status, "done");
  // Worker should have slept at least once (after draining it polled an empty store).
  assert.ok(sleepCalls.length >= 1);
  // Stop is idempotent.
  await worker.stop();
  assert.equal(worker.isRunning(), false);
});

test("heartbeat renews lease for in-flight processing records", async () => {
  const store = new InMemoryOutboxStore();
  const rec = store.enqueue({ eventId: "evt_hb", eventType: "work", payload: {} });
  // Simulate a claimed/processing record owned by worker_test.
  rec.status = "processing";
  rec.lockedBy = "worker_test";
  rec.lockedAt = new Date("2026-01-01T00:00:00Z");
  rec.attempts = 1;

  const worker = new WorkerRuntime({
    store,
    handlers: [makeHandler("work", async () => undefined)],
    workerId: "worker_test",
    heartbeatIntervalMs: 50,
    leaseMs: 5000,
    now: () => new Date("2026-01-01T00:00:01Z"),
    sleep: async () => new Promise((resolve) => setTimeout(resolve, 1)),
    pollIntervalMs: 50,
  });

  worker.start();
  // Allow heartbeat timer to fire.
  await new Promise((resolve) => setTimeout(resolve, 80));
  await worker.stop();

  assert.ok(store.heartbeats.length >= 1);
  const hb = store.heartbeats[0]!;
  assert.equal(hb.workerId, "worker_test");
  assert.equal(hb.leaseMs, 5000);
  // Lease was renewed.
  assert.equal(rec.lockedAt?.toISOString(), "2026-01-01T00:00:01.000Z");
});
