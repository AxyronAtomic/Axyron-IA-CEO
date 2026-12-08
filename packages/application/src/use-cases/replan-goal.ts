import {
  DomainError,
  assertGoalTransition,
  assertPlanTransition,
  buildOutboxEventForType,
} from "@axyron/domain";
import type { Goal, Plan } from "@axyron/domain";
import type { ClockPort, GoalRepositoryPort, IdPort, OutboxPort, PlanRepositoryPort, UnitOfWorkPort } from "../ports.ts";
import { PRODUCER, assertFound, assertGoalTenant, nextPlanVersion } from "./shared.ts";

export interface ReplanGoalDeps {
  goals: GoalRepositoryPort;
  plans: PlanRepositoryPort;
  outbox: OutboxPort;
  clock: ClockPort;
  ids: IdPort;
  uow: UnitOfWorkPort;
}

export interface ReplanGoalInput {
  tenant_id: string;
  goal_id: string;
  requested_by: string;
  summary?: string;
}

export interface ReplanGoalResult {
  goal: Goal;
  new_plan: Plan;
  superseded_plan_ids: string[];
}

const REPLAN_SOURCE_STATUSES = new Set(["failed", "blocked", "evaluating"]);

export async function replanGoal(deps: ReplanGoalDeps, input: ReplanGoalInput): Promise<ReplanGoalResult> {
  if (!input.tenant_id || typeof input.tenant_id !== "string" || input.tenant_id.trim().length === 0) {
    throw new DomainError("TENANT_REQUIRED", "tenant_id is required", 400);
  }
  if (!input.goal_id || typeof input.goal_id !== "string" || input.goal_id.trim().length === 0) {
    throw new DomainError("VALIDATION_ERROR", "goal_id is required", 400);
  }
  if (!input.requested_by || typeof input.requested_by !== "string" || input.requested_by.trim().length === 0) {
    throw new DomainError("VALIDATION_ERROR", "requested_by is required", 400);
  }
  if (input.summary !== undefined && typeof input.summary !== "string") {
    throw new DomainError("VALIDATION_ERROR", "summary must be string", 400);
  }

  const now = deps.clock.nowIso();

  return deps.uow.run(async () => {
    const goal = assertFound(await deps.goals.getById(input.tenant_id, input.goal_id), "goal");
    assertGoalTenant(goal, input.tenant_id);

    if (!REPLAN_SOURCE_STATUSES.has(goal.status)) {
      throw new DomainError(
        "INVALID_STATE_TRANSITION",
        `Goal cannot be replanned from status ${goal.status} (allowed: failed, blocked, evaluating)`,
        409,
      );
    }

    // 1) Move goal to replanning.
    assertGoalTransition(goal.status, "replanning");
    let currentGoal: Goal = {
      ...goal,
      status: "replanning",
      updated_at: now,
      version: goal.version + 1,
    };
    await deps.goals.save(currentGoal);

    // 2) Supersede/cancel previous non-terminal plans for this goal.
    const existingPlans = await deps.plans.listByGoal(input.tenant_id, input.goal_id);
    const supersededPlanIds: string[] = [];
    for (const plan of existingPlans) {
      if (plan.status === "active") {
        assertPlanTransition(plan.status, "superseded");
        const updated: Plan = { ...plan, status: "superseded", updated_at: now };
        await deps.plans.save(updated);
        supersededPlanIds.push(plan.plan_id);
      } else if (plan.status === "draft") {
        assertPlanTransition(plan.status, "cancelled");
        const updated: Plan = { ...plan, status: "cancelled", updated_at: now };
        await deps.plans.save(updated);
        supersededPlanIds.push(plan.plan_id);
      }
      // completed/failed/cancelled/superseded are left as-is.
    }

    // 3) Create new plan versioned and activate it.
    const version = nextPlanVersion(existingPlans);
    const newPlan: Plan = {
      tenant_id: input.tenant_id,
      plan_id: deps.ids.newId("plan"),
      goal_id: goal.goal_id,
      version,
      status: "draft",
      created_by: input.requested_by,
      created_at: now,
      updated_at: now,
      ...(input.summary !== undefined ? { summary: input.summary } : {}),
    };
    assertPlanTransition(newPlan.status, "active");
    const activePlan: Plan = { ...newPlan, status: "active", updated_at: now };
    await deps.plans.save(activePlan);

    // 4) Move goal to planned.
    assertGoalTransition(currentGoal.status, "planned");
    currentGoal = {
      ...currentGoal,
      status: "planned",
      updated_at: now,
      version: currentGoal.version + 1,
    };
    await deps.goals.save(currentGoal);

    const event = buildOutboxEventForType({
      tenant_id: input.tenant_id,
      producer: PRODUCER,
      event_type: "axyron.goal.replanned.v1",
      subject_kind: "goal",
      subject_id: goal.goal_id,
      occurred_at: now,
      payload: {
        goal_id: goal.goal_id,
        tenant_id: goal.tenant_id,
        from_status: goal.status,
        to_status: "planned",
        new_plan_id: activePlan.plan_id,
        new_plan_version: activePlan.version,
        superseded_plan_ids: supersededPlanIds,
        requested_by: input.requested_by,
      },
    });

    await deps.outbox.append([event]);

    return { goal: currentGoal, new_plan: activePlan, superseded_plan_ids: supersededPlanIds };
  });
}
