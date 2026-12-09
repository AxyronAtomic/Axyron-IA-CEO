/**
 * Outbox-backed OODA worker (C02).
 *
 * Consumes `outbox_events` rows through `@axyron/queue` (OutboxDispatcher /
 * WorkerRuntime) and runs real application use cases instead of simulating:
 *
 * - `axyron.task.evaluated.v1` -> `evaluateGoal` (when the task reached a
 *   terminal success state). `EVIDENCE_REQUIRED` is acknowledged as `skipped`
 *   because the goal simply is not ready yet; the event already did its job.
 * - `axyron.goal.evaluated.v1` -> records a replan recommendation decision when
 *   the goal landed in `failed` / `blocked`. It never mutates the goal.
 *
 * Everything is deterministic: no LLM, no external providers. Time and sleep
 * can be injected for tests.
 */
import { randomUUID } from "node:crypto";

import { DomainError, newId } from "@axyron/domain";
import { evaluateGoal } from "@axyron/application";
import {
  DEFAULT_WORKER_OPTIONS,
  MissingJobHandlerError,
  OutboxDispatcher,
  WorkerRuntime,
  type DispatchResult,
  type JobHandler,
  type OutboxRecord,
  type OutboxStore,
  type WorkerRuntimeOptions,
} from "@axyron/queue";
import { createDbOutboxWorkerStore, insertDecision, type AnyDb } from "@axyron/db";

import { createDbApplicationPorts } from "./application-runtime.ts";

const TASK_EVALUATED_EVENT = "axyron.task.evaluated.v1";
const GOAL_EVALUATED_EVENT = "axyron.goal.evaluated.v1";
/** Actor recorded for every side effect produced by the OODA loop. */
export const OODA_ACTOR_ID = "system-ooda-loop";

export interface OutboxWorkerLogEntry {
  event_type: string;
  event_id: string;
  outcome: "done" | "failed" | "dead_letter" | "skipped";
  detail?: string;
}

export interface OutboxWorkerOptions {
  db: AnyDb;
  /** Tenant scope for claims and fallback for payloads without `tenant_id`. */
  tenantId?: string;
  workerId?: string;
  pollIntervalMs?: number;
  batchSize?: number;
  leaseMs?: number;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
  logger?: (entry: OutboxWorkerLogEntry) => void;
}

export interface OutboxHandlerDeps {
  db: AnyDb;
  tenantId?: string;
  logger?: (entry: OutboxWorkerLogEntry) => void;
}

export interface StartedOutboxWorker {
  stop: () => Promise<void>;
  dispatchOnce: () => Promise<DispatchResult>;
}

// ---------------------------------------------------------------------------
// Payload helpers
// ---------------------------------------------------------------------------

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function readString(source: Record<string, unknown>, key: string): string | undefined {
  const value = source[key];
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

/**
 * Builds the real outbox handlers. They share the dispatcher contract:
 * throwing means retry/dead-letter, returning means the event is done.
 */
export function createOutboxHandlers(deps: OutboxHandlerDeps): JobHandler<unknown>[] {
  const log = (entry: OutboxWorkerLogEntry): void => {
    deps.logger?.(entry);
  };

  const taskEvaluated: JobHandler<unknown> = {
    eventType: TASK_EVALUATED_EVENT,
    async handle(record: OutboxRecord<unknown>): Promise<void> {
      const payload = asRecord(record.payload);
      const goalId = readString(payload, "goal_id");
      const tenantId = readString(payload, "tenant_id") ?? deps.tenantId;
      const toStatus = readString(payload, "to_status");

      if (!goalId || !tenantId) {
        throw new Error(`${TASK_EVALUATED_EVENT} payload requires goal_id and tenant_id (event ${record.eventId})`);
      }

      if (toStatus !== "succeeded" && toStatus !== "verified") {
        log({
          event_type: record.eventType,
          event_id: record.eventId,
          outcome: "done",
          detail: `task status '${toStatus ?? "unknown"}' does not require goal evaluation`,
        });
        return;
      }

      const ports = createDbApplicationPorts(deps.db, {
        tenantId,
        actorId: OODA_ACTOR_ID,
        actorType: "system",
      });

      try {
        const result = await evaluateGoal(
          {
            goals: ports.goals,
            tasks: ports.tasks,
            evidence: ports.evidence,
            outbox: ports.outbox,
            clock: ports.clock,
            ids: ports.ids,
            uow: ports.uow,
          },
          { tenant_id: tenantId, goal_id: goalId, evaluated_by: OODA_ACTOR_ID },
        );
        log({
          event_type: record.eventType,
          event_id: record.eventId,
          outcome: "done",
          detail: `goal ${result.goal.goal_id} evaluated to '${result.goal.status}'`,
        });
      } catch (err) {
        if (err instanceof DomainError && err.code === "EVIDENCE_REQUIRED") {
          // Not a worker failure: the goal is simply not ready to be evaluated.
          log({
            event_type: record.eventType,
            event_id: record.eventId,
            outcome: "skipped",
            detail: err.message,
          });
          return;
        }
        throw err;
      }
    },
  };

  const goalEvaluated: JobHandler<unknown> = {
    eventType: GOAL_EVALUATED_EVENT,
    async handle(record: OutboxRecord<unknown>): Promise<void> {
      const payload = asRecord(record.payload);
      const goalId = readString(payload, "goal_id");
      const tenantId = readString(payload, "tenant_id") ?? deps.tenantId;
      const toStatus = readString(payload, "to_status");

      if (!goalId || !tenantId) {
        throw new Error(`${GOAL_EVALUATED_EVENT} payload requires goal_id and tenant_id (event ${record.eventId})`);
      }

      if (toStatus !== "failed" && toStatus !== "blocked") {
        log({
          event_type: record.eventType,
          event_id: record.eventId,
          outcome: "done",
          detail: `goal ${goalId} evaluated to '${toStatus ?? "unknown"}'; no replan recommendation needed`,
        });
        return;
      }

      // Record the recommendation only. Goal state is owned by the evaluation
      // use case and must not be changed from the worker.
      await insertDecision(deps.db, {
        id: newId("dec"),
        tenantId,
        goalId,
        actorType: "system",
        actorId: OODA_ACTOR_ID,
        decisionType: "replan_recommendation",
        summary: `Replan recommended: goal ${goalId} is ${toStatus}`,
        rationale: `Goal evaluation ended in '${toStatus}'; a new plan version is recommended before retrying.`,
        inputRefs: [{ type: "outbox_event", id: record.eventId }],
        output: { goal_id: goalId, to_status: toStatus, recommended_action: "replan" },
      });
      log({
        event_type: record.eventType,
        event_id: record.eventId,
        outcome: "done",
        detail: `replan recommendation recorded for goal ${goalId} ('${toStatus}')`,
      });
    },
  };

  return [taskEvaluated, goalEvaluated];
}

// ---------------------------------------------------------------------------
// Runtime
// ---------------------------------------------------------------------------

/**
 * WorkerRuntime whose dispatcher is configured with `onMissingHandler`.
 * `WorkerRuntime.runLoop()` calls `this.dispatchOnce()`, so overriding it keeps
 * the poll loop, lease heartbeat and graceful stop, while routing unknown event
 * types through our logging hook before they are retried/dead-lettered.
 */
class OutboxWorkerRuntime extends WorkerRuntime<unknown> {
  private readonly outboxDispatcher: OutboxDispatcher<unknown>;

  constructor(input: {
    runtime: WorkerRuntimeOptions<unknown>;
    batchSize: number;
    leaseMs: number;
    now: () => Date;
    onMissingHandler: (record: OutboxRecord<unknown>) => void;
  }) {
    super(input.runtime);
    this.outboxDispatcher = new OutboxDispatcher<unknown>({
      store: input.runtime.store,
      handlers: input.runtime.handlers,
      workerId: this.workerId,
      batchSize: input.batchSize,
      leaseMs: input.leaseMs,
      now: input.now,
      onMissingHandler: input.onMissingHandler,
    });
  }

  override async dispatchOnce(): Promise<DispatchResult> {
    return this.outboxDispatcher.dispatchOnce();
  }
}

function reportMissingHandler(
  record: OutboxRecord<unknown>,
  logger: OutboxWorkerOptions["logger"],
): never {
  logger?.({
    event_type: record.eventType,
    event_id: record.eventId,
    outcome: "failed",
    detail: `no handler registered for event type '${record.eventType}'`,
  });
  // Re-throw so the dispatcher applies retry/backoff/dead-letter instead of
  // silently dropping the event.
  throw new MissingJobHandlerError(record.eventType);
}

/**
 * Creates the DB-backed store + dispatcher + worker runtime and starts polling.
 * `stop()` is idempotent and waits for the in-flight cycle.
 */
export async function startOutboxWorker(options: OutboxWorkerOptions): Promise<StartedOutboxWorker> {
  const store: OutboxStore<unknown> = createDbOutboxWorkerStore(
    options.db,
    options.tenantId !== undefined ? { tenantId: options.tenantId } : {},
  );

  const handlers = createOutboxHandlers({
    db: options.db,
    ...(options.tenantId !== undefined ? { tenantId: options.tenantId } : {}),
    ...(options.logger !== undefined ? { logger: options.logger } : {}),
  });

  const workerId = options.workerId ?? `outbox-worker-${randomUUID()}`;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_WORKER_OPTIONS.pollIntervalMs;
  const batchSize = options.batchSize ?? DEFAULT_WORKER_OPTIONS.batchSize;
  const leaseMs = options.leaseMs ?? DEFAULT_WORKER_OPTIONS.leaseMs;
  const now = options.now ?? DEFAULT_WORKER_OPTIONS.now;
  const sleep = options.sleep ?? DEFAULT_WORKER_OPTIONS.sleep;
  const heartbeatIntervalMs = Math.max(1, Math.floor(leaseMs / 3));

  const runtime = new OutboxWorkerRuntime({
    runtime: {
      store,
      handlers,
      workerId,
      pollIntervalMs,
      batchSize,
      leaseMs,
      heartbeatIntervalMs,
      now,
      sleep,
    },
    batchSize,
    leaseMs,
    now,
    onMissingHandler: (record) => reportMissingHandler(record, options.logger),
  });

  const signal = options.signal;
  const onAbort = (): void => {
    void runtime.stop();
  };

  if (signal?.aborted) {
    // Already cancelled: expose a no-op handle without starting the loop.
  } else {
    runtime.start();
    signal?.addEventListener("abort", onAbort, { once: true });
  }

  return {
    stop: async (): Promise<void> => {
      signal?.removeEventListener("abort", onAbort);
      await runtime.stop();
    },
    dispatchOnce: (): Promise<DispatchResult> => runtime.dispatchOnce(),
  };
}
