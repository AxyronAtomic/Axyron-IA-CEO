import { DomainError } from "./primitives.ts";
import type { ApprovalStatus, GoalStatus, PlanStatus, TaskStatus } from "./primitives.ts";

const GOAL_TRANSITIONS: Record<GoalStatus, readonly GoalStatus[]> = {
  draft: ["planned", "cancelled"],
  planned: ["in_progress", "pending_approval", "blocked", "cancelled"],
  in_progress: ["evaluating", "blocked", "pending_approval", "cancelled"],
  evaluating: ["completed", "replanning", "blocked", "failed"],
  pending_approval: ["planned", "rejected", "blocked", "cancelled"],
  blocked: ["replanning", "cancelled", "planned"],
  replanning: ["planned", "failed", "cancelled"],
  completed: [],
  failed: ["replanning", "cancelled"],
  cancelled: [],
  rejected: ["cancelled"],
};

const TASK_TRANSITIONS: Record<TaskStatus, readonly TaskStatus[]> = {
  pending: ["ready", "blocked", "cancelled"],
  ready: ["pending_approval", "queued", "blocked", "cancelled"],
  pending_approval: ["ready", "rejected", "cancelled"],
  queued: ["leased", "failed", "cancelled"],
  leased: ["running", "failed", "queued"],
  running: ["succeeded", "failed", "blocked", "cancelled"],
  succeeded: ["verified", "blocked"],
  failed: ["ready", "dead_letter", "cancelled"],
  blocked: ["ready", "cancelled"],
  dead_letter: [],
  rejected: [],
  cancelled: [],
  verified: [],
};

const PLAN_TRANSITIONS: Record<PlanStatus, readonly PlanStatus[]> = {
  draft: ["active", "cancelled"],
  active: ["superseded", "completed", "failed", "cancelled"],
  superseded: [],
  completed: [],
  failed: [],
  cancelled: [],
};

const APPROVAL_TRANSITIONS: Record<ApprovalStatus, readonly ApprovalStatus[]> = {
  pending: ["approved", "rejected", "expired", "cancelled"],
  approved: [],
  rejected: [],
  expired: [],
  cancelled: [],
};

export function canTransitionGoal(from: GoalStatus, to: GoalStatus): boolean {
  return GOAL_TRANSITIONS[from].includes(to);
}
export function canTransitionTask(from: TaskStatus, to: TaskStatus): boolean {
  return TASK_TRANSITIONS[from].includes(to);
}
export function canTransitionPlan(from: PlanStatus, to: PlanStatus): boolean {
  return PLAN_TRANSITIONS[from].includes(to);
}
export function canTransitionApproval(from: ApprovalStatus, to: ApprovalStatus): boolean {
  return APPROVAL_TRANSITIONS[from].includes(to);
}

export function assertGoalTransition(from: GoalStatus, to: GoalStatus): void {
  if (!canTransitionGoal(from, to)) {
    throw new DomainError("INVALID_STATE_TRANSITION", `Goal transition not allowed: ${from} -> ${to}`, 409);
  }
}
export function assertTaskTransition(from: TaskStatus, to: TaskStatus): void {
  if (!canTransitionTask(from, to)) {
    throw new DomainError("INVALID_STATE_TRANSITION", `Task transition not allowed: ${from} -> ${to}`, 409);
  }
}
export function assertPlanTransition(from: PlanStatus, to: PlanStatus): void {
  if (!canTransitionPlan(from, to)) {
    throw new DomainError("INVALID_STATE_TRANSITION", `Plan transition not allowed: ${from} -> ${to}`, 409);
  }
}
export function assertApprovalTransition(from: ApprovalStatus, to: ApprovalStatus): void {
  if (!canTransitionApproval(from, to)) {
    throw new DomainError("INVALID_STATE_TRANSITION", `Approval transition not allowed: ${from} -> ${to}`, 409);
  }
}

export function assertTransition<T extends string>(
  kind: "goal" | "plan" | "task" | "approval",
  from: T,
  to: T,
): void {
  // Narrow convenience used by generic flows.
  switch (kind) {
    case "goal":
      return assertGoalTransition(from as GoalStatus, to as GoalStatus);
    case "plan":
      return assertPlanTransition(from as PlanStatus, to as PlanStatus);
    case "task":
      return assertTaskTransition(from as TaskStatus, to as TaskStatus);
    case "approval":
      return assertApprovalTransition(from as ApprovalStatus, to as ApprovalStatus);
  }
}
