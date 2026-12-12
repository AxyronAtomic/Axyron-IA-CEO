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
 * - `axyron.approval.expiry_sweep.v1` -> expires overdue pending approvals
 *   (`expireApprovals`), recording an append-only `reject` decision with reason
 *   `expired`. The same sweep can run on the poll cycle via `sweepIntervalMs`.
 *
 * Everything is deterministic: no LLM, no external providers. Time and sleep
 * can be injected for tests.
 */
import { randomUUID } from "node:crypto";

import { DomainError, newId } from "@axyron/domain";
import { evaluateGoal, runOodaCycle } from "@axyron/application";
import { expireApprovalRequest } from "@axyron/security";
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
import {
  createDbOutboxWorkerStore,
  heartbeatWorker,
  insertDecision,
  listApprovalRequests,
  listGoalsByTenant,
  markStaleWorkers,
  registerWorker,
  setWorkerStatus,
  type AnyDb,
} from "@axyron/db";

import { createDbApplicationPorts, createDbApprovalStore } from "./application-runtime.ts";

const TASK_EVALUATED_EVENT = "axyron.task.evaluated.v1";
const GOAL_EVALUATED_EVENT = "axyron.goal.evaluated.v1";
const APPROVAL_EXPIRY_SWEEP_EVENT = "axyron.approval.expiry_sweep.v1";
/** Actor recorded on the `reject` decision written when an approval expires. */
const APPROVAL_EXPIRY_ACTOR_ID = "system-approval-expiry";
/** `listApprovalRequests` clamps the limit to [1, 500]; 500 inspects the most per tenant. */
const DEFAULT_EXPIRY_SWEEP_LIMIT = 500;
/** Actor recorded for every side effect produced by the OODA loop. */
export const OODA_ACTOR_ID = "system-ooda-loop";

export interface OutboxWorkerLogEntry {
  event_type: string;
  event_id: string;
  outcome: "done" | "failed" | "dead_letter" | "skipped";
  detail?: string;
}

export type OutboxWorkerLogger = (entry: OutboxWorkerLogEntry) => void;

export interface OutboxWorkerOptions {
  db: AnyDb;
  /** Tenant scope for claims and fallback for payloads without `tenant_id`. */
  tenantId?: string;
  workerId?: string;
  pollIntervalMs?: number;
  batchSize?: number;
  leaseMs?: number;
  /**
   * Enables the approval-expiry sweep inside the poll loop: at most one
   * `expireApprovals` pass per interval, executed on each poll cycle (no extra
   * timers) before dispatching outbox events. The interval is measured with
   * `now`, so tests can advance it deterministically. Disabled by default.
   */
  /** How often the OODA goal-evaluation tick runs on the poll cycle (0/undefined disables). */
  oodaIntervalMs?: number;
  sweepIntervalMs?: number;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
  logger?: OutboxWorkerLogger;
}

export interface OutboxHandlerDeps {
  db: AnyDb;
  tenantId?: string;
  now?: () => Date;
  logger?: OutboxWorkerLogger;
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
// Approval expiry
// ---------------------------------------------------------------------------

export interface ExpireApprovalsDeps {
  db: AnyDb;
  /**
   * Restrict the sweep to one tenant. When omitted, every tenant that
   * currently has pending approvals is discovered and swept (the underlying
   * `listApprovalRequests` repo is tenant-scoped).
   */
  tenantId?: string;
  now?: () => Date;
  logger?: OutboxWorkerLogger;
  /** Max pending approvals inspected per tenant (repo clamps to 1..500). */
  limit?: number;
}

export interface ExpireApprovalsResult {
  /** Pending approvals inspected. */
  checked: number;
  /** Approvals transitioned to `expired` by this pass. */
  expired: number;
}

/**
 * Expires pending approval requests whose `expiresAt` is at or before `now`.
 *
 * Each transition goes through `expireApprovalRequest`, which atomically
 * appends a `reject` decision with reason `expired` and moves the request to
 * `expired`. The pass is idempotent: an already expired (or otherwise
 * decided) request is no longer `pending`, so a second pass counts it as 0.
 */
export async function expireApprovals(deps: ExpireApprovalsDeps): Promise<ExpireApprovalsResult> {
  const clock = deps.now ?? (() => new Date());
  const at = clock().toISOString();
  const atMs = new Date(at).getTime();
  const limit = deps.limit ?? DEFAULT_EXPIRY_SWEEP_LIMIT;
  const store = createDbApprovalStore(deps.db);

  const tenantIds =
    deps.tenantId !== undefined
      ? [deps.tenantId]
      : (
          await deps.db.query<{ tenant_id: string }>(
            `SELECT DISTINCT tenant_id FROM approval_requests WHERE status = 'pending'`,
          )
        ).rows.map((row) => row.tenant_id);

  let checked = 0;
  let expired = 0;
  for (const tenantId of tenantIds) {
    const pending = await listApprovalRequests(deps.db, { tenantId, status: "pending", limit });
    checked += pending.length;
    for (const request of pending) {
      if (request.expires_at === null) continue;
      if (new Date(request.expires_at).getTime() > atMs) continue;
      const result = await expireApprovalRequest(store, {
        tenantId,
        requestId: request.id,
        at,
        actorId: APPROVAL_EXPIRY_ACTOR_ID,
      });
      if (result === null) continue;
      expired += 1;
      deps.logger?.({
        event_type: APPROVAL_EXPIRY_SWEEP_EVENT,
        event_id: request.id,
        outcome: "done",
        detail: `approval ${request.id} expired at ${at}`,
      });
    }
  }
  return { checked, expired };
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
            plans: ports.plans,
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

  const approvalExpirySweep: JobHandler<unknown> = {
    eventType: APPROVAL_EXPIRY_SWEEP_EVENT,
    async handle(record: OutboxRecord<unknown>): Promise<void> {
      const payload = asRecord(record.payload);
      const tenantId = readString(payload, "tenant_id") ?? deps.tenantId;
      const result = await expireApprovals({
        db: deps.db,
        ...(tenantId !== undefined ? { tenantId } : {}),
        ...(deps.now !== undefined ? { now: deps.now } : {}),
        ...(deps.logger !== undefined ? { logger: deps.logger } : {}),
      });
      log({
        event_type: record.eventType,
        event_id: record.eventId,
        outcome: "done",
        detail: `approval expiry sweep: expired ${result.expired} of ${result.checked} checked`,
      });
    },
  };

  return [taskEvaluated, goalEvaluated, approvalExpirySweep];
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
  private readonly clock: () => Date;
  private readonly sweep: (() => Promise<void>) | undefined;
  private readonly sweepIntervalMs: number | undefined;
  private readonly ooda: (() => Promise<void>) | undefined;
  private readonly oodaIntervalMs: number | undefined;
  private lastSweepAtMs: number | null = null;
  private lastOodaAtMs: number | null = null;

  constructor(input: {
    runtime: WorkerRuntimeOptions<unknown>;
    batchSize: number;
    leaseMs: number;
    now: () => Date;
    onMissingHandler: (record: OutboxRecord<unknown>) => void;
    sweep?: () => Promise<void>;
    sweepIntervalMs?: number;
    ooda?: () => Promise<void>;
    oodaIntervalMs?: number;
  }) {
    super(input.runtime);
    this.clock = input.now;
    this.sweep = input.sweep;
    this.sweepIntervalMs = input.sweepIntervalMs;
    this.ooda = input.ooda;
    this.oodaIntervalMs = input.oodaIntervalMs;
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
    await this.runSweepIfDue();
    await this.runOodaIfDue();
    return this.outboxDispatcher.dispatchOnce();
  }

  /**
   * Approval-expiry sweep attached to the poll cycle (no extra timers): runs at
   * most once per `sweepIntervalMs` according to the injected clock. Failures
   * are logged by the sweep itself and never block outbox dispatch.
   */
  private async runSweepIfDue(): Promise<void> {
    if (!this.sweep || this.sweepIntervalMs === undefined) return;
    const nowMs = this.clock().getTime();
    if (this.lastSweepAtMs !== null && nowMs - this.lastSweepAtMs < this.sweepIntervalMs) return;
    this.lastSweepAtMs = nowMs;
    try {
      await this.sweep();
    } catch {
      // Never let the sweep break event dispatch.
    }
  }

  /**
   * Periodic OODA tick: evaluates active goals at most once per
   * `oodaIntervalMs`. Individual goal failures are logged by the tick itself.
   */
  private async runOodaIfDue(): Promise<void> {
    if (!this.ooda || this.oodaIntervalMs === undefined) return;
    const nowMs = this.clock().getTime();
    if (this.lastOodaAtMs !== null && nowMs - this.lastOodaAtMs < this.oodaIntervalMs) return;
    this.lastOodaAtMs = nowMs;
    try {
      await this.ooda();
    } catch {
      // Never let the OODA tick break event dispatch.
    }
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

  const workerId = options.workerId ?? `outbox-worker-${randomUUID()}`;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_WORKER_OPTIONS.pollIntervalMs;
  const batchSize = options.batchSize ?? DEFAULT_WORKER_OPTIONS.batchSize;
  const leaseMs = options.leaseMs ?? DEFAULT_WORKER_OPTIONS.leaseMs;
  const now = options.now ?? DEFAULT_WORKER_OPTIONS.now;
  const sleep = options.sleep ?? DEFAULT_WORKER_OPTIONS.sleep;
  const heartbeatIntervalMs = Math.max(1, Math.floor(leaseMs / 3));

  const handlers = createOutboxHandlers({
    db: options.db,
    ...(options.tenantId !== undefined ? { tenantId: options.tenantId } : {}),
    now,
    ...(options.logger !== undefined ? { logger: options.logger } : {}),
  });

  const registry = options.tenantId !== undefined
    ? { tenantId: options.tenantId, workerId }
    : undefined;
  if (registry) {
    await registerWorker(options.db, {
      id: newId("wreg"),
      tenantId: registry.tenantId,
      workerId,
      metadata: { service: "control-plane-worker" },
      now: now().toISOString(),
    });
  }

  const sweepIntervalMs = options.sweepIntervalMs;
  const sweep =
    sweepIntervalMs !== undefined && sweepIntervalMs > 0
      ? async (): Promise<void> => {
          try {
            const result = await expireApprovals({
              db: options.db,
              ...(options.tenantId !== undefined ? { tenantId: options.tenantId } : {}),
              now,
              ...(options.logger !== undefined ? { logger: options.logger } : {}),
            });
            if (result.expired > 0) {
              options.logger?.({
                event_type: APPROVAL_EXPIRY_SWEEP_EVENT,
                event_id: "sweep",
                outcome: "done",
                detail: `approval expiry sweep: expired ${result.expired} of ${result.checked} checked`,
              });
            }
          } catch (err) {
            options.logger?.({
              event_type: APPROVAL_EXPIRY_SWEEP_EVENT,
              event_id: "sweep",
              outcome: "failed",
              detail: err instanceof Error ? err.message : String(err),
            });
          }
          if (registry) {
            try {
              await heartbeatWorker(options.db, { tenantId: registry.tenantId, workerId, now: now().toISOString() });
              await markStaleWorkers(options.db, { staleAfterMs: 5 * 60_000, now: now() });
            } catch (err) {
              options.logger?.({
                event_type: "axyron.worker.registry.v1",
                event_id: workerId,
                outcome: "failed",
                detail: err instanceof Error ? err.message : String(err),
              });
            }
          }
        }
      : undefined;

  const oodaIntervalMs = options.oodaIntervalMs;
  const ooda =
    oodaIntervalMs !== undefined && oodaIntervalMs > 0
      ? async (): Promise<void> => {
          const tenantIds = options.tenantId !== undefined
            ? [options.tenantId]
            : (
                await options.db.query<{ tenant_id: string }>(
                  `SELECT DISTINCT tenant_id FROM goals WHERE status IN ('in_progress','evaluating')`,
                )
              ).rows.map((row) => row.tenant_id);
          for (const tenantId of tenantIds) {
            const goals = await listGoalsByTenant(options.db, tenantId);
            for (const goal of goals) {
              if (goal.status !== "in_progress" && goal.status !== "evaluating") continue;
              try {
                const ports = createDbApplicationPorts(options.db, {
                  tenantId,
                  actorId: OODA_ACTOR_ID,
                  actorType: "system",
                });
                const result = await runOodaCycle(ports, {
                  tenant_id: tenantId,
                  goal_id: goal.id,
                  evaluated_by: OODA_ACTOR_ID,
                });
                options.logger?.({
                  event_type: "axyron.ooda.tick.v1",
                  event_id: goal.id,
                  outcome: "done",
                  detail: `${result.decision.action}:${result.outcome}`,
                });
              } catch (err) {
                if (err instanceof DomainError) {
                  options.logger?.({
                    event_type: "axyron.ooda.tick.v1",
                    event_id: goal.id,
                    outcome: "failed",
                    detail: err.message,
                  });
                  continue;
                }
                throw err;
              }
            }
          }
        }
      : undefined;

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
    ...(sweep !== undefined ? { sweep, sweepIntervalMs } : {}),
    ...(ooda !== undefined ? { ooda, oodaIntervalMs } : {}),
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
      if (registry) {
        // Best effort: the DB may already be closed by the owner during shutdown.
        try {
          await setWorkerStatus(options.db, {
            tenantId: registry.tenantId,
            workerId,
            status: "stopped",
            now: now().toISOString(),
          });
        } catch (err) {
          options.logger?.({
            event_type: "axyron.worker.registry.v1",
            event_id: workerId,
            outcome: "failed",
            detail: err instanceof Error ? err.message : String(err),
          });
        }
      }
    },
    dispatchOnce: (): Promise<DispatchResult> => runtime.dispatchOnce(),
  };
}
