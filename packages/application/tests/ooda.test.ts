/**
 * OODA coordinator (C02, R-01): deterministic decision + guarded evaluation.
 */
import test from "node:test";
import assert from "node:assert/strict";

import type { Goal, Plan, Task } from "@axyron/domain";
import { decideNextAction, runOodaCycle, type OodaCycleDeps } from "../src/index.ts";

const TENANT = "tenant_test";
const USER = "user_test";
const NOW = "2026-01-01T00:00:00.000Z";

function makeGoal(overrides: Partial<Goal> = {}): Goal {
  return {
    tenant_id: TENANT,
    goal_id: "goal_1",
    title: "Goal",
    status: "in_progress",
    priority: "normal",
    risk_level: "low",
    success_criteria: [],
    created_by: USER,
    created_at: NOW,
    updated_at: NOW,
    version: 1,
    ...overrides,
  };
}

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    tenant_id: TENANT,
    task_id: "task_1",
    plan_id: "plan_1",
    goal_id: "goal_1",
    title: "Task",
    status: "succeeded",
    priority: "normal",
    risk_level: "low",
    success_criteria: [],
    created_by: USER,
    created_at: NOW,
    updated_at: NOW,
    version: 1,
    ...overrides,
  };
}

function makeDeps(input: { goal: Goal; tasks: Task[]; plans?: Plan[] }): OodaCycleDeps {
  const goals = new Map([[input.goal.goal_id, input.goal]]);
  const plans = input.plans ?? [];
  const deps = {
    goals: {
      getById: async (_tenantId: string, id: string) => goals.get(id) ?? null,
      save: async (goal: Goal) => {
        goals.set(goal.goal_id, goal);
      },
    },
    tasks: {
      getById: async (_tenantId: string, id: string) => input.tasks.find((task) => task.task_id === id) ?? null,
      listByPlan: async () => [],
      listByGoal: async () => input.tasks,
      save: async (task: Task) => {
        const index = input.tasks.findIndex((entry) => entry.task_id === task.task_id);
        if (index >= 0) input.tasks[index] = task;
      },
    },
    plans: {
      getById: async (_tenantId: string, id: string) => plans.find((plan) => plan.plan_id === id) ?? null,
      listByGoal: async () => plans,
      save: async (plan: Plan) => {
        const index = plans.findIndex((entry) => entry.plan_id === plan.plan_id);
        if (index >= 0) plans[index] = plan;
      },
    },
    evidence: {
      listByTask: async () => [],
      listByGoal: async () => [],
      save: async () => undefined,
    },
    outbox: { append: async () => undefined },
    clock: { nowIso: () => NOW },
    ids: { newId: (prefix: string) => `${prefix}_1` },
    uow: { run: async <T>(fn: () => Promise<T>): Promise<T> => fn() },
  };
  return deps as unknown as OodaCycleDeps;
}

test("OODA decides replan when a task failed and noop for terminal goals", async () => {
  const failed = await decideNextAction(
    makeDeps({ goal: makeGoal(), tasks: [makeTask({ status: "failed" })] }),
    { tenant_id: TENANT, goal_id: "goal_1" },
  );
  assert.equal(failed.decision.action, "replan");
  assert.equal(failed.decision.reason, "failed_tasks");
  assert.equal(failed.observation.tasks_failed, 1);

  const terminal = await decideNextAction(
    makeDeps({ goal: makeGoal({ status: "completed" }), tasks: [] }),
    { tenant_id: TENANT, goal_id: "goal_1" },
  );
  assert.equal(terminal.decision.action, "noop");
  assert.equal(terminal.decision.reason, "goal_terminal");
});

test("OODA waits for pending tasks and for approvals", async () => {
  const pending = await decideNextAction(
    makeDeps({ goal: makeGoal(), tasks: [makeTask({ status: "pending" })] }),
    { tenant_id: TENANT, goal_id: "goal_1" },
  );
  assert.equal(pending.decision.action, "noop");
  assert.equal(pending.decision.reason, "tasks_pending");

  const approval = await decideNextAction(
    makeDeps({ goal: makeGoal({ status: "pending_approval" }), tasks: [] }),
    { tenant_id: TENANT, goal_id: "goal_1" },
  );
  assert.equal(approval.decision.action, "wait_approval");
});

test("OODA evaluates the goal when every task succeeded", async () => {
  const plan: Plan = {
    tenant_id: TENANT,
    plan_id: "plan_1",
    goal_id: "goal_1",
    version: 1,
    status: "active",
    created_by: USER,
    created_at: NOW,
    updated_at: NOW,
  };
  const deps = makeDeps({ goal: makeGoal(), tasks: [makeTask({ status: "succeeded" })], plans: [plan] });

  const result = await runOodaCycle(deps, { tenant_id: TENANT, goal_id: "goal_1", evaluated_by: USER });
  assert.equal(result.decision.action, "evaluate_goal");
  assert.equal(result.outcome, "evaluated");
  assert.equal((await deps.goals.getById(TENANT, "goal_1"))?.status, "completed");
  assert.equal((await deps.plans.listByGoal(TENANT, "goal_1"))[0]?.status, "completed");
});

test("OODA recommends replan without mutating when there are blocked tasks", async () => {
  const deps = makeDeps({ goal: makeGoal(), tasks: [makeTask({ status: "blocked" })] });
  const result = await runOodaCycle(deps, { tenant_id: TENANT, goal_id: "goal_1", evaluated_by: USER });
  assert.equal(result.decision.action, "replan");
  assert.equal(result.outcome, "recommended");
  assert.equal((await deps.goals.getById(TENANT, "goal_1"))?.status, "in_progress");
});
