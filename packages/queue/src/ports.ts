import type { OutboxRecord } from "./types.ts";

export interface ClaimPendingParams {
  workerId: string;
  limit: number;
  leaseMs: number;
  now: Date;
}

export interface MarkDoneParams {
  id: string;
  workerId: string;
  now: Date;
}

export interface MarkFailedParams {
  id: string;
  workerId: string;
  now: Date;
  error: string;
  /**
   * When true, the record must be moved to dead_letter (no further retries).
   * When false, the record must be moved back to pending/failed-for-retry state
   * and be available at nextAvailableAt.
   */
  deadLetter: boolean;
  nextAvailableAt: Date;
}

export interface HeartbeatParams {
  /** Worker owning the leases to renew. */
  workerId: string;
  leaseMs: number;
  now: Date;
  /**
   * Optional record ids to renew. When omitted, implementation should renew
   * all processing records owned by workerId (recommended).
   */
  ids?: string[];
}

/**
 * Port for outbox persistence. Implementations must be safe for concurrent workers
 * (in-memory fake uses simple locking; real impl should use DB transactions/row locks).
 */
export interface OutboxStore<TPayload = unknown> {
  /**
   * Atomically claims up to `limit` dispatchable records for `workerId`.
   * A dispatchable record is: status pending/failed(retryable) AND availableAt <= now,
   * OR status processing with an expired lease.
   * Implementation should mark claimed records as processing, set lockedAt/lockedBy,
   * extend lease window, and increment attempts.
   */
  claimPending(params: ClaimPendingParams): Promise<OutboxRecord<TPayload>[]>;

  /** Marks a processing record as done. Should be idempotent for the same record. */
  markDone(params: MarkDoneParams): Promise<void>;

  /** Marks a processing record as failed or dead-lettered. */
  markFailed(params: MarkFailedParams): Promise<void>;

  /** Renews lease for in-flight records owned by workerId. */
  heartbeat(params: HeartbeatParams): Promise<void>;

  /**
   * Returns true if any record with this eventId has already been processed successfully.
   * Used for event_id idempotency.
   */
  isEventProcessed(eventId: string): Promise<boolean>;
}

export interface JobHandler<TPayload = unknown> {
  readonly eventType: string;
  handle(record: OutboxRecord<TPayload>): Promise<void>;
}

export interface Queue {
  /** Dispatches a single batch. Useful for tests and manual ticking. */
  dispatchOnce(): Promise<import("./types.ts").DispatchResult>;
}

export interface Worker {
  /** Starts the poll loop (non-blocking). */
  start(): void;
  /** Requests graceful stop and waits for the current cycle to finish. */
  stop(): Promise<void>;
  isRunning(): boolean;
}
