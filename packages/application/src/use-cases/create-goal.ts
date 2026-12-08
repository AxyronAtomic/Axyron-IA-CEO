import {
  buildOutboxEventForType,
  validateCreateGoalCommand,
} from "@axyron/domain";
import type { CreateGoalCommand, Goal } from "@axyron/domain";
import type { ClockPort, GoalRepositoryPort, IdPort, OutboxPort, UnitOfWorkPort } from "../ports.ts";
import { PRODUCER } from "./shared.ts";

export interface CreateGoalDeps {
  goals: GoalRepositoryPort;
  outbox: OutboxPort;
  clock: ClockPort;
  ids: IdPort;
  uow: UnitOfWorkPort;
}

export interface CreateGoalResult {
  goal: Goal;
}

export async function createGoal(deps: CreateGoalDeps, cmd: CreateGoalCommand): Promise<CreateGoalResult> {
  const normalized = validateCreateGoalCommand(cmd);
  const now = deps.clock.nowIso();
  const goal: Goal = {
    tenant_id: cmd.tenant_id,
    goal_id: deps.ids.newId("goal"),
    title: cmd.title.trim(),
    status: "draft",
    priority: normalized.priority,
    risk_level: normalized.risk_level,
    success_criteria: normalized.success_criteria,
    created_by: cmd.created_by,
    created_at: now,
    updated_at: now,
    version: 1,
    ...(cmd.description !== undefined ? { description: cmd.description } : {}),
  };

  const event = buildOutboxEventForType({
    tenant_id: goal.tenant_id,
    producer: PRODUCER,
    event_type: "axyron.goal.created.v1",
    subject_kind: "goal",
    subject_id: goal.goal_id,
    occurred_at: now,
    payload: {
      goal_id: goal.goal_id,
      tenant_id: goal.tenant_id,
      title: goal.title,
      status: goal.status,
      priority: goal.priority,
      risk_level: goal.risk_level,
      success_criteria: goal.success_criteria,
      created_by: goal.created_by,
    },
  });

  await deps.uow.run(async () => {
    await deps.goals.save(goal);
    await deps.outbox.append([event]);
  });

  return { goal };
}
