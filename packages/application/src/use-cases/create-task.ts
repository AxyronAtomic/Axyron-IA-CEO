import {
  buildOutboxEventForType,
  validateCreateTaskCommand,
} from "@axyron/domain";
import type { CreateTaskCommand, Task } from "@axyron/domain";
import type { ClockPort, GoalRepositoryPort, IdPort, OutboxPort, PlanRepositoryPort, TaskRepositoryPort, UnitOfWorkPort } from "../ports.ts";
import { PRODUCER, assertFound, assertGoalTenant, assertPlanBelongsToGoal, assertPlanTenant } from "./shared.ts";

export interface CreateTaskDeps {
  goals: GoalRepositoryPort;
  plans: PlanRepositoryPort;
  tasks: TaskRepositoryPort;
  outbox: OutboxPort;
  clock: ClockPort;
  ids: IdPort;
  uow: UnitOfWorkPort;
}

export interface CreateTaskResult {
  task: Task;
}

export async function createTask(deps: CreateTaskDeps, cmd: CreateTaskCommand): Promise<CreateTaskResult> {
  const normalized = validateCreateTaskCommand(cmd);
  const now = deps.clock.nowIso();

  return deps.uow.run(async () => {
    const goal = assertFound(await deps.goals.getById(cmd.tenant_id, cmd.goal_id), "goal");
    assertGoalTenant(goal, cmd.tenant_id);
    const plan = assertFound(await deps.plans.getById(cmd.tenant_id, cmd.plan_id), "plan");
    assertPlanTenant(plan, cmd.tenant_id);
    assertPlanBelongsToGoal(plan, cmd.goal_id);

    const task: Task = {
      tenant_id: cmd.tenant_id,
      task_id: deps.ids.newId("task"),
      plan_id: cmd.plan_id,
      goal_id: cmd.goal_id,
      title: cmd.title.trim(),
      status: "pending",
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
      tenant_id: cmd.tenant_id,
      producer: PRODUCER,
      event_type: "axyron.task.created.v1",
      subject_kind: "task",
      subject_id: task.task_id,
      occurred_at: now,
      payload: {
        task_id: task.task_id,
        plan_id: task.plan_id,
        goal_id: task.goal_id,
        tenant_id: task.tenant_id,
        status: task.status,
        title: task.title,
      },
    });

    await deps.tasks.save(task);
    await deps.outbox.append([event]);
    return { task };
  });
}
