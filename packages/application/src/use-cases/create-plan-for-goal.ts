import {
  DomainError,
  assertGoalTransition,
  assertPlanTransition,
  buildOutboxEventForType,
  validateCreatePlanCommand,
} from "@axyron/domain";
import type { CreatePlanCommand, Goal, Plan } from "@axyron/domain";
import type { ClockPort, GoalRepositoryPort, IdPort, OutboxPort, PlanRepositoryPort, UnitOfWorkPort } from "../ports.ts";
import { PRODUCER, assertFound, assertGoalTenant, nextPlanVersion } from "./shared.ts";

export interface CreatePlanForGoalDeps {
  goals: GoalRepositoryPort;
  plans: PlanRepositoryPort;
  outbox: OutboxPort;
  clock: ClockPort;
  ids: IdPort;
  uow: UnitOfWorkPort;
}

export interface CreatePlanForGoalResult {
  goal: Goal;
  plan: Plan;
}

export async function createPlanForGoal(
  deps: CreatePlanForGoalDeps,
  cmd: CreatePlanCommand,
): Promise<CreatePlanForGoalResult> {
  validateCreatePlanCommand(cmd);
  const now = deps.clock.nowIso();

  return deps.uow.run(async () => {
    const goal = assertFound(await deps.goals.getById(cmd.tenant_id, cmd.goal_id), "goal");
    assertGoalTenant(goal, cmd.tenant_id);

    // Initial planning only: goal must be draft. Replanning uses ReplanGoal.
    if (goal.status !== "draft") {
      throw new DomainError(
        "INVALID_STATE_TRANSITION",
        `CreatePlanForGoal requires goal in draft status (got ${goal.status}); use replan flow for non-draft goals`,
        409,
      );
    }

    const existing = await deps.plans.listByGoal(cmd.tenant_id, cmd.goal_id);
    const version = nextPlanVersion(existing);

    const plan: Plan = {
      tenant_id: cmd.tenant_id,
      plan_id: deps.ids.newId("plan"),
      goal_id: goal.goal_id,
      version,
      status: "draft",
      created_by: cmd.created_by,
      created_at: now,
      updated_at: now,
      ...(cmd.summary !== undefined ? { summary: cmd.summary } : {}),
    };

    // Activate plan and move goal to planned (both valid transitions).
    assertPlanTransition(plan.status, "active");
    const activePlan: Plan = { ...plan, status: "active", updated_at: now };

    assertGoalTransition(goal.status, "planned");
    const plannedGoal: Goal = {
      ...goal,
      status: "planned",
      updated_at: now,
      version: goal.version + 1,
    };

    const planEvent = buildOutboxEventForType({
      tenant_id: cmd.tenant_id,
      producer: PRODUCER,
      event_type: "axyron.plan.created.v1",
      subject_kind: "plan",
      subject_id: activePlan.plan_id,
      occurred_at: now,
      payload: {
        plan_id: activePlan.plan_id,
        goal_id: activePlan.goal_id,
        tenant_id: activePlan.tenant_id,
        version: activePlan.version,
        status: activePlan.status,
      },
    });
    const goalEvent = buildOutboxEventForType({
      tenant_id: cmd.tenant_id,
      producer: PRODUCER,
      event_type: "axyron.goal.planned.v1",
      subject_kind: "goal",
      subject_id: plannedGoal.goal_id,
      occurred_at: now,
      payload: {
        goal_id: plannedGoal.goal_id,
        tenant_id: plannedGoal.tenant_id,
        from_status: goal.status,
        to_status: plannedGoal.status,
        plan_id: activePlan.plan_id,
      },
    });

    await deps.plans.save(activePlan);
    await deps.goals.save(plannedGoal);
    await deps.outbox.append([planEvent, goalEvent]);

    return { goal: plannedGoal, plan: activePlan };
  });
}
