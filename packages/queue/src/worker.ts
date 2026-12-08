import { OutboxDispatcher } from "./dispatcher.ts";
import type { OutboxStore, JobHandler, Queue, Worker } from "./ports.ts";
import type { DispatchResult, WorkerOptions } from "./types.ts";
import { DEFAULT_WORKER_OPTIONS } from "./types.ts";

export interface WorkerRuntimeOptions<TPayload = unknown> extends Partial<WorkerOptions> {
  store: OutboxStore<TPayload>;
  handlers: JobHandler<TPayload>[];
}

function randomWorkerId(): string {
  const rand = Math.random().toString(16).slice(2, 10);
  return `worker_${Date.now().toString(16)}_${rand}`;
}

/**
 * Simple in-process worker runtime with poll loop, lease heartbeat and graceful stop.
 * It delivers outbox records at-least-once; handlers should be idempotent.
 */
export class WorkerRuntime<TPayload = unknown> implements Worker, Queue {
  readonly workerId: string;
  private readonly dispatcher: OutboxDispatcher<TPayload>;
  private readonly store: OutboxStore<TPayload>;
  private readonly pollIntervalMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly leaseMs: number;
  private readonly now: () => Date;
  private readonly sleep: (ms: number) => Promise<void>;

  private running = false;
  private loopPromise: Promise<void> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private stopRequested = false;
  private wakeSleep: (() => void) | null = null;

  constructor(options: WorkerRuntimeOptions<TPayload>) {
    this.workerId = options.workerId ?? randomWorkerId();
    this.store = options.store;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_WORKER_OPTIONS.pollIntervalMs;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_WORKER_OPTIONS.heartbeatIntervalMs;
    this.leaseMs = options.leaseMs ?? DEFAULT_WORKER_OPTIONS.leaseMs;
    this.now = options.now ?? DEFAULT_WORKER_OPTIONS.now;
    this.sleep = options.sleep ?? DEFAULT_WORKER_OPTIONS.sleep;

    this.dispatcher = new OutboxDispatcher({
      store: options.store,
      handlers: options.handlers,
      workerId: this.workerId,
      batchSize: options.batchSize ?? DEFAULT_WORKER_OPTIONS.batchSize,
      leaseMs: this.leaseMs,
      baseBackoffMs: options.baseBackoffMs ?? DEFAULT_WORKER_OPTIONS.baseBackoffMs,
      maxBackoffMs: options.maxBackoffMs ?? DEFAULT_WORKER_OPTIONS.maxBackoffMs,
      now: this.now,
    });
  }

  /** Dispatch a single batch (no loop). Useful for deterministic tests. */
  async dispatchOnce(): Promise<DispatchResult> {
    return this.dispatcher.dispatchOnce();
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.stopRequested = false;
    this.startHeartbeat();
    this.loopPromise = this.runLoop();
  }

  async stop(): Promise<void> {
    if (!this.running && !this.loopPromise) return;
    this.stopRequested = true;
    this.running = false;
    this.stopHeartbeat();
    if (this.wakeSleep) {
      this.wakeSleep();
      this.wakeSleep = null;
    }
    if (this.loopPromise) {
      await this.loopPromise;
      this.loopPromise = null;
    }
  }

  isRunning(): boolean {
    return this.running;
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      // Fire-and-forget; errors are swallowed to keep the loop alive.
      void this.store
        .heartbeat({ workerId: this.workerId, leaseMs: this.leaseMs, now: this.now() })
        .catch(() => undefined);
    }, this.heartbeatIntervalMs);
    // Do not keep Node process alive just because of heartbeat.
    if (typeof (this.heartbeatTimer as unknown as { unref?: () => void }).unref === "function") {
      (this.heartbeatTimer as unknown as { unref: () => void }).unref();
    }
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private interruptibleSleep(ms: number): Promise<void> {
    if (this.sleep !== DEFAULT_WORKER_OPTIONS.sleep) {
      // Custom sleep (tests): still make it interruptible by stop().
      return new Promise<void>((resolve) => {
        let done = false;
        const finish = (): void => {
          if (done) return;
          done = true;
          this.wakeSleep = null;
          resolve();
        };
        this.wakeSleep = finish;
        void Promise.resolve(this.sleep(ms)).then(finish, finish);
      });
    }
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.wakeSleep = null;
        resolve();
      }, ms);
      this.wakeSleep = () => {
        clearTimeout(timer);
        this.wakeSleep = null;
        resolve();
      };
    });
  }

  private async runLoop(): Promise<void> {
    while (!this.stopRequested) {
      let result: DispatchResult;
      try {
        result = await this.dispatchOnce();
      } catch {
        // Store/infra error: back off briefly and continue while running.
        if (this.stopRequested) break;
        await this.interruptibleSleep(this.pollIntervalMs);
        continue;
      }

      if (this.stopRequested) break;
      if (result.claimed === 0) {
        await this.interruptibleSleep(this.pollIntervalMs);
      }
      // If work was claimed, loop immediately to drain backlog.
    }
  }
}
