/** Outbox record status lifecycle. */
export type OutboxStatus = "pending" | "processing" | "done" | "failed" | "dead_letter";

export interface OutboxRecord<TPayload = unknown> {
  /** Store-level record id (unique row id). */
  id: string;
  /** Business event id used for idempotency. */
  eventId: string;
  /** Event type used for handler routing. */
  eventType: string;
  /** Opaque payload delivered to the handler. */
  payload: TPayload;
  status: OutboxStatus;
  /** Number of handler attempts already performed (increments on failure/claim policy). */
  attempts: number;
  /** Max handler attempts before dead-letter. */
  maxAttempts: number;
  /** Earliest time the record may be claimed/dispatched. */
  availableAt: Date;
  /** Lease owner timestamp; null when not leased. */
  lockedAt: Date | null;
  /** Worker id holding the lease; null when not leased. */
  lockedBy: string | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface DispatchResult {
  claimed: number;
  succeeded: number;
  failed: number;
  deadLettered: number;
  skippedIdempotent: number;
}

export interface WorkerOptions {
  /** Poll interval when no work was claimed. */
  pollIntervalMs: number;
  /** Max records to claim per dispatch cycle. */
  batchSize: number;
  /** Lease duration for claimed records. */
  leaseMs: number;
  /** Heartbeat interval; should be < leaseMs. */
  heartbeatIntervalMs: number;
  /** Base delay for retry backoff (exponential). */
  baseBackoffMs: number;
  /** Upper bound for retry backoff. */
  maxBackoffMs: number;
  /** Optional worker id (generated if omitted). */
  workerId?: string;
  /** Clock for tests. Defaults to () => new Date(). */
  now?: () => Date;
  /** Sleep function for tests. Defaults to real timer. */
  sleep?: (ms: number) => Promise<void>;
}

export const DEFAULT_WORKER_OPTIONS: Omit<Required<WorkerOptions>, "workerId"> = {
  pollIntervalMs: 100,
  batchSize: 10,
  leaseMs: 30_000,
  heartbeatIntervalMs: 10_000,
  baseBackoffMs: 100,
  maxBackoffMs: 5_000,
  now: () => new Date(),
  sleep: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
};
