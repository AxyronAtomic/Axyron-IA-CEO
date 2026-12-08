/** @axyron/queue - Outbox dispatcher + worker runtime (in-process, ports-based). */

export const QUEUE_MODULE = "queue" as const;

export type {
  OutboxStatus,
  OutboxRecord,
  DispatchResult,
  WorkerOptions,
} from "./types.ts";
export { DEFAULT_WORKER_OPTIONS } from "./types.ts";

export type {
  ClaimPendingParams,
  MarkDoneParams,
  MarkFailedParams,
  HeartbeatParams,
  OutboxStore,
  JobHandler,
  Queue,
  Worker,
} from "./ports.ts";

export { OutboxDispatcher, MissingJobHandlerError } from "./dispatcher.ts";
export type { OutboxDispatcherOptions } from "./dispatcher.ts";

export { WorkerRuntime } from "./worker.ts";
export type { WorkerRuntimeOptions } from "./worker.ts";
