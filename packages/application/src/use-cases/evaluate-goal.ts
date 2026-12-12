import {
  DomainError,
  assertGoalTransition,
  assertPlanTransition,
  buildOutboxEventForType,
  evaluateGoalSuccess,
} from "@axyron/domain";
import type { Evidence, Goal, GoalEvaluation, Task } from "@axyron/domain";
import type { ClockPort, EvidenceRepositoryPort, GoalRepositoryPort, IdPort, OutboxPort, PlanRepositoryPort, TaskRepositoryPort, UnitOfWorkPort } from "../ports.ts";
import { PRODUCER, assertFound, assertGoalTenant } from "./shared.ts";

export interface EvaluateGoalDeps {
  goals: GoalRepositoryPort;
  tasks: TaskRepositoryPort;
  plans: PlanRepositoryPort;
  evidence: EvidenceRepositoryPort;
  outbox: OutboxPort;
  clock: ClockPort;
  ids: IdPort;
  uow: UnitOfWorkPort;
}

export interface EvaluateGoalResult {
  goal: Goal;
  evaluation: GoalEvaluation;
  task_summary: {
    total: number;
    satisfied: number;
    failed: number;
    blocked: number;
    pending: number;
  };
}

function hasExplicitDenialGoal(evidence: Evidence[], requiredCriterionIds: string[]): boolean {
  const required = new Set(requiredCriterionIds);
  return evidence.some((e) => {
    const cid = e.payload["criterion_id"];
    if (typeof cid !== "string" || !required.has(cid)) return false;
    return e.payload["attested"] === false || e.payload["approved"] === false || e.payload["denied"] === true;
  });
}

function isTaskTerminalSuccess(task: Task): boolean {
  return task.status === "succeeded" || task.status === "verified";
}

function isTaskTerminalFailure(task: Task): boolean {
  return task.status === "failed" || task.status === "dead_letter" || task.status === "cancelled" || task.status === "rejected";
}

function isTaskBlocked(task: Task): boolean {
  return task.status === "blocked";
}

export async function evaluateGoal(deps: EvaluateGoalDeps, input: {
  tenant_id: string;
  goal_id: string;
  evaluated_by: string;
}): Promise<EvaluateGoalResult> {
  const now = deps.clock.nowIso();

  return deps.uow.run(async () => {
    const goal = assertFound(await deps.goals.getById(input.tenant_id, input.goal_id), "goal");
    assertGoalTenant(goal, input.tenant_id);

    let current: Goal = goal;

    // Allow evaluation from in_progress (transition to evaluating first) or evaluating.
    if (current.status === "in_progress") {
      assertGoalTransition(current.status, "evaluating");
      current = { ...current, status: "evaluating", updated_at: now, version: current.version + 1 };
      await deps.goals.save(current);
    } else if (current.status !== "evaluating") {
      throw new DomainError(
        "INVALID_STATE_TRANSITION",
        `Goal cannot be evaluated from status ${current.status}`,
        409,
      );
    }

    const tasks = await deps.tasks.listByGoal(input.tenant_id, input.goal_id);
    const goalEvidence = await deps.evidence.listByGoal(input.tenant_id, input.goal_id);

    // Build task lookup for task_status criteria.
    const tasksById: Record<string, { status: Task["status"] }> = {};
    for (const t of tasks) {
      tasksById[t.task_id] = { status: t.status };
    }

    const evaluation = evaluateGoalSuccess(goal.goal_id, goal.success_criteria, {
      evidence: goalEvidence,
      tasksById,
    });

    const summary = {
      total: tasks.length,
      satisfied: tasks.filter(isTaskTerminalSuccess).length,
      failed: tasks.filter(isTaskTerminalFailure).length,
      blocked: tasks.filter(isTaskBlocked).length,
      pending: tasks.filter((t) => !isTaskTerminalSuccess(t) && !isTaskTerminalFailure(t) && !isTaskBlocked(t)).length,
    };

    // Aggregate decision.
    let nextStatus: Goal["status"];
    const requiredIds = goal.success_criteria.filter((c) => c.required).map((c) => c.id);
    const goalDenied = hasExplicitDenialGoal(goalEvidence, requiredIds);

    if (summary.failed > 0) {
      nextStatus = "failed";
    } else if (summary.blocked > 0) {
      nextStatus = "blocked";
    } else if (summary.pending > 0) {
      // Tasks not done yet - cannot complete goal.
      throw new DomainError(
        "EVIDENCE_REQUIRED",
        "Goal cannot be completed: one or more tasks are not in a terminal success state",
        409,
        { goal_id: goal.goal_id, task_summary: summary },
      );
    } else if (!evaluation.status || evaluation.status !== "satisfied") {
      if (goalDenied) {
        nextStatus = "failed";
      } else {
        throw new DomainError(
          "EVIDENCE_REQUIRED",
          "Goal success criteria are not satisfied; required evidence is missing",
          409,
          { goal_id: goal.goal_id, criteria: evaluation.criteria, task_summary: summary },
        );
      }
    } else {
      // All tasks terminal-success and goal criteria satisfied.
      nextStatus = "completed";
    }

    assertGoalTransition(current.status, nextStatus);

    // Close the goal's active plan with the goal outcome.
    if (nextStatus === "completed" || nextStatus === "failed") {
      const planStatus = nextStatus === "completed" ? "completed" : "failed";
      const plans = await deps.plans.listByGoal(input.tenant_id, input.goal_id);
      for (const plan of plans) {
        if (plan.status !== "active") continue;
        assertPlanTransition(plan.status, planStatus);
        await deps.plans.save({ ...plan, status: planStatus, updated_at: now });
      }
    }

    const updated: Goal = {
      ...current,
      status: nextStatus,
      updated_at: now,
      version: current.version + 1,
      ...(nextStatus === "completed" ? { completed_at: now } : {}),
    };

    const event = buildOutboxEventForType({
      tenant_id: input.tenant_id,
      producer: PRODUCER,
      event_type: "axyron.goal.evaluated.v1",
      subject_kind: "goal",
      subject_id: goal.goal_id,
      occurred_at: now,
      payload: {
        goal_id: goal.goal_id,
        tenant_id: goal.tenant_id,
        from_status: current.status,
        to_status: nextStatus,
        satisfied: nextStatus === "completed",
        criteria: evaluation.criteria,
        task_summary: summary,
        evaluated_by: input.evaluated_by,
      },
    });

    await deps.goals.save(updated);
    await deps.outbox.append([event]);

    return { goal: updated, evaluation, task_summary: summary };
  });
}
