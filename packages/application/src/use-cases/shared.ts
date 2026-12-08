import { DomainError, requireTenantMatch } from "@axyron/domain";
import type { Goal, Plan, Task } from "@axyron/domain";

export const PRODUCER = "axyron.application" as const;

export function assertFound<T>(value: T | null, resource: string): T {
  if (value === null) {
    throw new DomainError("NOT_FOUND", `${resource} not found`, 404);
  }
  return value;
}

export function assertGoalTenant(goal: Goal, tenantId: string): void {
  requireTenantMatch(goal.tenant_id, tenantId, "goal");
}

export function assertPlanTenant(plan: Plan, tenantId: string): void {
  requireTenantMatch(plan.tenant_id, tenantId, "plan");
}

export function assertTaskTenant(task: Task, tenantId: string): void {
  requireTenantMatch(task.tenant_id, tenantId, "task");
}

export function assertPlanBelongsToGoal(plan: Plan, goalId: string): void {
  if (plan.goal_id !== goalId) {
    throw new DomainError("VALIDATION_ERROR", "plan.goal_id does not match goal_id", 400);
  }
}

export function assertTaskBelongsToGoal(task: Task, goalId: string): void {
  if (task.goal_id !== goalId) {
    throw new DomainError("VALIDATION_ERROR", "task.goal_id does not match goal_id", 400);
  }
}

export function nextPlanVersion(existing: Plan[]): number {
  let max = 0;
  for (const p of existing) {
    if (p.version > max) max = p.version;
  }
  return max + 1;
}
