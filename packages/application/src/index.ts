/** @axyron/application - Use cases (Fase 1+). Deterministic, no LLM, no direct DB. */
export const APPLICATION_MODULE = "application" as const;

export * from "./ports.ts";

export * from "./use-cases/shared.ts";
export * from "./use-cases/create-goal.ts";
export * from "./use-cases/create-plan-for-goal.ts";
export * from "./use-cases/create-task.ts";
export * from "./use-cases/attach-evidence.ts";
export * from "./use-cases/evaluate-task.ts";
export * from "./use-cases/evaluate-goal.ts";
export * from "./use-cases/request-approval.ts";
export * from "./use-cases/replan-goal.ts";
export * from "./ooda.ts";
