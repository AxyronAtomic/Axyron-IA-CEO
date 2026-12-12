/**
 * OODA coordinator (C02, R-01).
 *
 * Observe: load the goal and its tasks. Orient: summarize their states.
 * Decide: pick the next safe action (evaluate / replan recommendation / wait).
 * Act: only deterministic, state-machine-guarded evaluations are executed;
 * replanning is returned as a recommendation for the CEO/replan flow.
 */
import { DomainError } from "@axyron/domain";
import { evaluateGoal, type EvaluateGoalDeps } from "./use-cases/evaluate-goal.ts";

export type OodaCycleDeps = EvaluateGoalDeps;

export interface OodaInput {
  tenant_id: string;
  goal_id: string;
  evaluated_by: string;
}

export type OodaAction = "noop" | "evaluate_goal" | "replan" | "wait_approval";

export interface OodaDecision {
  action: OodaAction;
  reason: string;
  goal_id: string;
}

export interface OodaObservation {
  goal_id: string;
  goal_status: string;
  tasks_total: number;
  tasks_pending: number;
  tasks_failed: number;
  tasks_blocked: number;
  tasks_succeeded: number;
}

export interface OodaCycleResult {
  observation: OodaObservation;
  decision: OodaDecision;
  outcome: "noop" | "evaluated" | "skipped" | "recommended";
  detail?: string;
}

const TERMINAL_GOAL = new Set(["completed", "cancelled", "rejected"]);
const FAILED_TASK = new Set(["failed", "dead_letter", "cancelled", "rejected"]);
const SUCCESS_TASK = new Set(["succeeded", "verified"]);

export async function decideNextAction(
  deps: Pick<OodaCycleDeps, "goals" | "tasks">,
  input: { tenant_id: string; goal_id: string },
): Promise<{ observation: OodaObservation; decision: OodaDecision }> {
  const goal = await deps.goals.getById(input.tenant_id, input.goal_id);
  if (!goal) throw new DomainError("NOT_FOUND", "Goal not found", 404);

  const tasks = await deps.tasks.listByGoal(input.tenant_id, input.goal_id);
  const failed = tasks.filter((t) => FAILED_TASK.has(t.status)).length;
  const blocked = tasks.filter((t) => t.status === "blocked").length;
  const succeeded = tasks.filter((t) => SUCCESS_TASK.has(t.status)).length;
  const pending = tasks.length - failed - blocked - succeeded;

  const observation: OodaObservation = {
    goal_id: goal.goal_id,
    goal_status: goal.status,
    tasks_total: tasks.length,
    tasks_pending: pending,
    tasks_failed: failed,
    tasks_blocked: blocked,
    tasks_succeeded: succeeded,
  };

  let decision: OodaDecision;
  if (TERMINAL_GOAL.has(goal.status)) {
    decision = { action: "noop", reason: "goal_terminal", goal_id: goal.goal_id };
  } else if (goal.status === "pending_approval") {
    decision = { action: "wait_approval", reason: "goal_pending_approval", goal_id: goal.goal_id };
  } else if (failed > 0) {
    decision = { action: "replan", reason: "failed_tasks", goal_id: goal.goal_id };
  } else if (blocked > 0) {
    decision = { action: "replan", reason: "blocked_tasks", goal_id: goal.goal_id };
  } else if (pending > 0) {
    decision = { action: "noop", reason: "tasks_pending", goal_id: goal.goal_id };
  } else if (tasks.length > 0 && succeeded === tasks.length && (goal.status === "in_progress" || goal.status === "evaluating")) {
    decision = { action: "evaluate_goal", reason: "all_tasks_succeeded", goal_id: goal.goal_id };
  } else {
    decision = { action: "noop", reason: `goal_${goal.status}`, goal_id: goal.goal_id };
  }

  return { observation, decision };
}

export async function runOodaCycle(deps: OodaCycleDeps, input: OodaInput): Promise<OodaCycleResult> {
  const { observation, decision } = await decideNextAction(deps, input);

  if (decision.action === "evaluate_goal") {
    try {
      const result = await evaluateGoal(deps, {
        tenant_id: input.tenant_id,
        goal_id: input.goal_id,
        evaluated_by: input.evaluated_by,
      });
      return { observation, decision, outcome: "evaluated", detail: `goal is now ${result.goal.status}` };
    } catch (err) {
      if (err instanceof DomainError && err.code === "EVIDENCE_REQUIRED") {
        return { observation, decision, outcome: "skipped", detail: err.message };
      }
      throw err;
    }
  }

  if (decision.action === "replan") {
    return { observation, decision, outcome: "recommended", detail: "replan requires the CEO/replan flow" };
  }

  return { observation, decision, outcome: "noop" };
}
