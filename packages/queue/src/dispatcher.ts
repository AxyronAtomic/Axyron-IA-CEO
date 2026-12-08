import type { JobHandler, OutboxStore, Queue } from "./ports.ts";
import type { DispatchResult, OutboxRecord } from "./types.ts";

export interface OutboxDispatcherOptions<TPayload = unknown> {
  store: OutboxStore<TPayload>;
  handlers: JobHandler<TPayload>[];
  workerId: string;
  batchSize?: number;
  leaseMs?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  now?: () => Date;
  /**
   * Called when a record has no registered handler. Defaults to throwing,
   * which causes retry/dead-letter according to attempts.
   */
  onMissingHandler?: (record: OutboxRecord<TPayload>) => void | Promise<void>;
}

export class MissingJobHandlerError extends Error {
  readonly eventType: string;
  constructor(eventType: string) {
    super(`No job handler registered for event type '${eventType}'`);
    this.name = "MissingJobHandlerError";
    this.eventType = eventType;
  }
}

function computeBackoffMs(attempts: number, baseBackoffMs: number, maxBackoffMs: number): number {
  // attempts is the number of attempts already performed (including the one that just failed).
  const exp = Math.max(0, attempts - 1);
  const raw = baseBackoffMs * 2 ** exp;
  return Math.min(raw, maxBackoffMs);
}

function normalizeError(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

/**
 * In-process outbox dispatcher. It claims pending outbox records, enforces
 * event_id idempotency, routes to a handler by event type, and applies
 * retry/backoff/dead-letter transitions.
 */
export class OutboxDispatcher<TPayload = unknown> implements Queue {
  private readonly store: OutboxStore<TPayload>;
  private readonly handlers: Map<string, JobHandler<TPayload>>;
  private readonly workerId: string;
  private readonly batchSize: number;
  private readonly leaseMs: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly now: () => Date;
  private readonly onMissingHandler: ((record: OutboxRecord<TPayload>) => void | Promise<void>) | undefined;

  constructor(options: OutboxDispatcherOptions<TPayload>) {
    this.store = options.store;
    this.handlers = new Map();
    for (const handler of options.handlers) {
      if (this.handlers.has(handler.eventType)) {
        throw new Error(`Duplicate job handler registered for event type '${handler.eventType}'`);
      }
      this.handlers.set(handler.eventType, handler);
    }
    this.workerId = options.workerId;
    this.batchSize = options.batchSize ?? 10;
    this.leaseMs = options.leaseMs ?? 30_000;
    this.baseBackoffMs = options.baseBackoffMs ?? 100;
    this.maxBackoffMs = options.maxBackoffMs ?? 5_000;
    this.now = options.now ?? (() => new Date());
    this.onMissingHandler = options.onMissingHandler;
  }

  async dispatchOnce(): Promise<DispatchResult> {
    const now = this.now();
    const claimed = await this.store.claimPending({
      workerId: this.workerId,
      limit: this.batchSize,
      leaseMs: this.leaseMs,
      now,
    });

    const result: DispatchResult = {
      claimed: claimed.length,
      succeeded: 0,
      failed: 0,
      deadLettered: 0,
      skippedIdempotent: 0,
    };

    for (const record of claimed) {
      await this.dispatchRecord(record, result);
    }

    return result;
  }

  private async dispatchRecord(record: OutboxRecord<TPayload>, result: DispatchResult): Promise<void> {
    // Idempotency: if this event_id was already processed successfully, skip.
    const alreadyProcessed = await this.store.isEventProcessed(record.eventId);
    if (alreadyProcessed) {
      await this.store.markDone({ id: record.id, workerId: this.workerId, now: this.now() });
      result.skippedIdempotent += 1;
      return;
    }

    const handler = this.handlers.get(record.eventType);

    // Run handler. Only handler errors trigger retry/dead-letter.
    try {
      if (!handler) {
        if (this.onMissingHandler) {
          await this.onMissingHandler(record);
        } else {
          throw new MissingJobHandlerError(record.eventType);
        }
      } else {
        await handler.handle(record);
      }
    } catch (err) {
      const error = normalizeError(err);
      const attempts = record.attempts; // attempts already incremented by claimPending
      const deadLetter = attempts >= record.maxAttempts;
      const delayMs = computeBackoffMs(attempts, this.baseBackoffMs, this.maxBackoffMs);
      const nextAvailableAt = new Date(this.now().getTime() + delayMs);

      await this.store.markFailed({
        id: record.id,
        workerId: this.workerId,
        now: this.now(),
        error,
        deadLetter,
        nextAvailableAt,
      });

      if (deadLetter) {
        result.deadLettered += 1;
      } else {
        result.failed += 1;
      }
      return;
    }

    // Persist success. If this fails, the lease will expire and the record will be retried (at-least-once).
    await this.store.markDone({ id: record.id, workerId: this.workerId, now: this.now() });
    result.succeeded += 1;
  }
}
