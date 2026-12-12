/**
 * Executable entrypoint for the outbox-backed OODA worker.
 *
 * Responsibilities kept here (and out of `worker.ts`):
 * - load runtime configuration (`loadConfig`) and open/migrate the DB unless
 *   one is injected,
 * - start the real worker with a configurable poll interval and a JSON
 *   one-line-per-event logger on stdout,
 * - install SIGINT/SIGTERM handlers only when running as a real process,
 * - stop the worker gracefully and close the DB only if this module opened it.
 *
 * No LLM, no external providers: everything is deterministic and injectable
 * for tests (`db`, `sleep`, `signal`, `logger`, `installSignalHandlers`).
 */
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { loadConfig } from "@axyron/config";
import { migrateDb, openDb, type AnyDb } from "@axyron/db";

import {
  startOutboxWorker,
  type OutboxWorkerLogEntry,
  type StartedOutboxWorker,
} from "./worker.ts";

/** Env var that controls how long the worker waits between polls. */
export const WORKER_POLL_INTERVAL_ENV = "AXYRON_WORKER_POLL_INTERVAL_MS";
/** Default poll interval, matching the queue runtime default. */
export const DEFAULT_WORKER_POLL_INTERVAL_MS = 1000;
export const WORKER_SWEEP_INTERVAL_ENV = "AXYRON_WORKER_SWEEP_INTERVAL_MS";
export const DEFAULT_WORKER_SWEEP_INTERVAL_MS = 60_000;
export const WORKER_OODA_INTERVAL_ENV = "AXYRON_WORKER_OODA_INTERVAL_MS";
export const DEFAULT_WORKER_OODA_INTERVAL_MS = 30_000;

export interface WorkerMainOverrides {
  /** Pre-opened DB. When provided it is not migrated nor closed by this module. */
  db?: AnyDb;
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
  /** Install SIGINT/SIGTERM handlers. The real entrypoint passes true; tests do not. */
  installSignalHandlers?: boolean;
  /** Replacement for the stdout JSON logger (used by tests to capture entries). */
  logger?: (entry: OutboxWorkerLogEntry) => void;
}

export interface StartedWorkerMain extends StartedOutboxWorker {
  /** Resolves once the worker is polling (DB open/migrated and loop started). */
  ready: Promise<void>;
}

/**
 * Reads `AXYRON_WORKER_POLL_INTERVAL_MS` from `env`.
 * Empty/absent values fall back to {@link DEFAULT_WORKER_POLL_INTERVAL_MS};
 * anything that is not a non-negative integer is rejected.
 */
export function resolvePollIntervalMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env[WORKER_POLL_INTERVAL_ENV];
  if (raw === undefined || raw.trim() === "") return DEFAULT_WORKER_POLL_INTERVAL_MS;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`Invalid integer for ${WORKER_POLL_INTERVAL_ENV}: ${raw}`);
  }
  return value;
}

/** Reads `AXYRON_WORKER_SWEEP_INTERVAL_MS` (approval expiry sweep). */
export function resolveSweepIntervalMs(env: NodeJS.ProcessEnv): number {
  const raw = env[WORKER_SWEEP_INTERVAL_ENV];
  if (raw === undefined || raw.trim() === "") return DEFAULT_WORKER_SWEEP_INTERVAL_MS;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`Invalid integer for ${WORKER_SWEEP_INTERVAL_ENV}: ${raw}`);
  }
  return value;
}

/** Reads `AXYRON_WORKER_OODA_INTERVAL_MS` (periodic goal-evaluation tick; 0 disables). */
export function resolveOodaIntervalMs(env: NodeJS.ProcessEnv): number {
  const raw = env[WORKER_OODA_INTERVAL_ENV];
  if (raw === undefined || raw.trim() === "") return DEFAULT_WORKER_OODA_INTERVAL_MS;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`Invalid integer for ${WORKER_OODA_INTERVAL_ENV}: ${raw}`);
  }
  return value;
}

/** JSON-lines logger: exactly one object per event, one line each. */
export function createStdoutWorkerLogger(): (entry: OutboxWorkerLogEntry) => void {
  return (entry) => {
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      level: entry.outcome === "failed" || entry.outcome === "dead_letter" ? "error" : "info",
      service: "outbox-worker",
      ...entry,
    });
    process.stdout.write(`${line}\n`);
  };
}

/**
 * Boots the OODA outbox worker.
 *
 * `stop()` is idempotent, removes signal/abort listeners and closes the DB only
 * when this module opened it. Caller-owned DBs stay usable after stop.
 */
export async function runWorkerMain(
  env: NodeJS.ProcessEnv = process.env,
  overrides: WorkerMainOverrides = {},
): Promise<StartedWorkerMain> {
  const config = loadConfig(env);
  // Validate before opening anything so a bad env fails fast and leaks nothing.
  const pollIntervalMs = resolvePollIntervalMs(env);
  const sweepIntervalMs = resolveSweepIntervalMs(env);
  const oodaIntervalMs = resolveOodaIntervalMs(env);
  const logger = overrides.logger ?? createStdoutWorkerLogger();

  const ownsDb = overrides.db === undefined;
  const db = overrides.db ?? (await openDb(config));
  if (ownsDb) {
    try {
      await migrateDb(db);
    } catch (err) {
      await db.close();
      throw err;
    }
  }

  const signal = overrides.signal;
  const worker = await startOutboxWorker({
    db,
    pollIntervalMs,
    sweepIntervalMs,
    ...(oodaIntervalMs > 0 ? { oodaIntervalMs } : {}),
    logger,
    ...(overrides.sleep !== undefined ? { sleep: overrides.sleep } : {}),
    ...(signal !== undefined ? { signal } : {}),
  });

  const signalHandlers: Array<{ signal: NodeJS.Signals; handler: () => void }> = [];
  const onExternalAbort = (): void => {
    void stop();
  };

  let stopPromise: Promise<void> | null = null;
  const stop = (): Promise<void> => {
    if (stopPromise) return stopPromise;
    stopPromise = (async (): Promise<void> => {
      for (const { signal: sig, handler } of signalHandlers) {
        process.off(sig, handler);
      }
      signal?.removeEventListener("abort", onExternalAbort);
      await worker.stop();
      if (ownsDb) {
        await db.close();
      }
    })();
    return stopPromise;
  };

  if (overrides.installSignalHandlers === true) {
    for (const sig of ["SIGINT", "SIGTERM"] as const) {
      const handler = (): void => {
        logger({
          event_type: "worker.signal",
          event_id: `signal:${sig}`,
          outcome: "done",
          detail: `received ${sig}; stopping worker`,
        });
        void stop();
      };
      signalHandlers.push({ signal: sig, handler });
      process.once(sig, handler);
    }
  }

  if (signal) {
    if (signal.aborted) {
      // Already cancelled: release resources before returning the handle.
      await stop();
    } else {
      signal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  return {
    stop,
    ready: Promise.resolve(),
    dispatchOnce: (): ReturnType<StartedOutboxWorker["dispatchOnce"]> => worker.dispatchOnce(),
  };
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return pathToFileURL(resolve(entry)).href === import.meta.url;
  } catch {
    return false;
  }
}

if (isMainModule()) {
  runWorkerMain(process.env, { installSignalHandlers: true }).catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
}
