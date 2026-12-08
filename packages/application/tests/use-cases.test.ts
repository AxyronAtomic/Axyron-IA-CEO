import test from "node:test";
import assert from "node:assert/strict";

import {
  attachEvidence,
  createGoal,
  createPlanForGoal,
  createTask,
  evaluateGoal,
  evaluateTask,
  replanGoal,
  requestApproval,
  type ApprovalRepositoryPort,
  type ClockPort,
  type EvidenceRepositoryPort,
  type GoalRepositoryPort,
  type IdPort,
  type OutboxPort,
  type PlanRepositoryPort,
  type PolicyPort,
  type TaskRepositoryPort,
  type UnitOfWorkPort,
} from "../src/index.ts";
import { DomainError } from "../../domain/src/index.ts";
import type { ApprovalRequest, Evidence, Goal, OutboxEventRecord, Plan, Task } from "../../domain/src/index.ts";

class FakeClock implements ClockPort {
  private t = 0;
  private readonly base: string;
  constructor(base = "2026-01-01T00:00:00.000Z") {
    this.base = base;
  }
  nowIso(): string {
    // deterministic increasing timestamps
    const d = new Date(this.base);
    d.setUTCSeconds(d.getUTCSeconds() + this.t++);
    return d.toISOString();
  }
}

class FakeIds implements IdPort {
  private n = 0;
  newId(prefix: string): string {
    this.n += 1;
    return `${prefix}_${this.n}`;
  }
}

class FakeOutbox implements OutboxPort {
  public events: OutboxEventRecord[] = [];
  async append(events: OutboxEventRecord[]): Promise<void> {
    this.events.push(...events);
  }
}

class InMemoryGoals implements GoalRepositoryPort {
  public items = new Map<string, Goal>();
  async getById(tenantId: string, goalId: string): Promise<Goal | null> {
    const g = this.items.get(goalId);
    if (!g || g.tenant_id !== tenantId) return null;
    return structuredClone(g);
  }
  async save(goal: Goal): Promise<void> {
    this.items.set(goal.goal_id, structuredClone(goal));
  }
}

class InMemoryPlans implements PlanRepositoryPort {
  public items = new Map<string, Plan>();
  async getById(tenantId: string, planId: string): Promise<Plan | null> {
    const p = this.items.get(planId);
    if (!p || p.tenant_id !== tenantId) return null;
    return structuredClone(p);
  }
  async listByGoal(tenantId: string, goalId: string): Promise<Plan[]> {
    return [...this.items.values()].filter((p) => p.tenant_id === tenantId && p.goal_id === goalId).map((p) => structuredClone(p));
  }
  async save(plan: Plan): Promise<void> {
    this.items.set(plan.plan_id, structuredClone(plan));
  }
}

class InMemoryTasks implements TaskRepositoryPort {
  public items = new Map<string, Task>();
  async getById(tenantId: string, taskId: string): Promise<Task | null> {
    const t = this.items.get(taskId);
    if (!t || t.tenant_id !== tenantId) return null;
    return structuredClone(t);
  }
  async listByPlan(tenantId: string, planId: string): Promise<Task[]> {
    return [...this.items.values()].filter((t) => t.tenant_id === tenantId && t.plan_id === planId).map((t) => structuredClone(t));
  }
  async listByGoal(tenantId: string, goalId: string): Promise<Task[]> {
    return [...this.items.values()].filter((t) => t.tenant_id === tenantId && t.goal_id === goalId).map((t) => structuredClone(t));
  }
  async save(task: Task): Promise<void> {
    this.items.set(task.task_id, structuredClone(task));
  }
}

class InMemoryEvidence implements EvidenceRepositoryPort {
  public items: Evidence[] = [];
  async listByTask(tenantId: string, taskId: string): Promise<Evidence[]> {
    return this.items.filter((e) => e.tenant_id === tenantId && e.task_id === taskId).map((e) => structuredClone(e));
  }
  async listByGoal(tenantId: string, goalId: string): Promise<Evidence[]> {
    return this.items.filter((e) => e.tenant_id === tenantId && e.goal_id === goalId).map((e) => structuredClone(e));
  }
  async save(evidence: Evidence): Promise<void> {
    this.items.push(structuredClone(evidence));
  }
}

class InMemoryApprovals implements ApprovalRepositoryPort {
  public items = new Map<string, ApprovalRequest>();
  async getById(tenantId: string, approvalRequestId: string): Promise<ApprovalRequest | null> {
    const a = this.items.get(approvalRequestId);
    if (!a || a.tenant_id !== tenantId) return null;
    return structuredClone(a);
  }
  async save(request: ApprovalRequest): Promise<void> {
    this.items.set(request.approval_request_id, structuredClone(request));
  }
}

class NoopUow implements UnitOfWorkPort {
  async run<T>(fn: () => Promise<T>): Promise<T> {
    return fn();
  }
}

class FakePolicy implements PolicyPort {
  private readonly reason: string | null;
  constructor(reason: string | null = "approval required by policy") {
    this.reason = reason;
  }
  async requiresApproval(): Promise<string | null> {
    return this.reason;
  }
}

function makeDeps(policyReason: string | null = "approval required by policy") {
  return {
    goals: new InMemoryGoals(),
    plans: new InMemoryPlans(),
    tasks: new InMemoryTasks(),
    evidence: new InMemoryEvidence(),
    approvals: new InMemoryApprovals(),
    outbox: new FakeOutbox(),
    clock: new FakeClock(),
    ids: new FakeIds(),
    policy: new FakePolicy(policyReason),
    uow: new NoopUow(),
  };
}

const TENANT = "tenant_a";
const USER = "user_1";

const criteria = [{ id: "c1", type: "manual_attestation", description: "done", required: true }] as const;

async function seedGoalAndPlan() {
  const deps = makeDeps();
  const g = await createGoal(deps, {
    tenant_id: TENANT,
    title: "Goal 1",
    description: "desc",
    priority: "high",
    risk_level: "low",
    success_criteria: [...criteria],
    created_by: USER,
  });
  const p = await createPlanForGoal(deps, {
    tenant_id: TENANT,
    goal_id: g.goal.goal_id,
    summary: "plan",
    created_by: USER,
  });
  return { deps, goal: p.goal, plan: p.plan };
}

test("CreateGoal creates draft goal and emits outbox", async () => {
  const deps = makeDeps();
  const res = await createGoal(deps, {
    tenant_id: TENANT,
    title: "  My Goal  ",
    success_criteria: [...criteria],
    created_by: USER,
  });
  assert.equal(res.goal.status, "draft");
  assert.equal(res.goal.title, "My Goal");
  assert.equal(res.goal.goal_id, "goal_1");
  assert.equal(res.goal.version, 1);
  assert.equal(deps.outbox.events.length, 1);
  assert.equal(deps.outbox.events[0]?.event_type, "axyron.goal.created.v1");
  assert.equal(deps.outbox.events[0]?.subject_id, res.goal.goal_id);
});

test("CreatePlanForGoal transitions goal draft->planned and creates active plan", async () => {
  const { deps, goal, plan } = await seedGoalAndPlan();
  assert.equal(goal.status, "planned");
  assert.equal(plan.status, "active");
  assert.equal(plan.version, 1);
  assert.equal(plan.goal_id, goal.goal_id);
  const types = deps.outbox.events.map((e) => e.event_type);
  assert.deepEqual(types, ["axyron.goal.created.v1", "axyron.plan.created.v1", "axyron.goal.planned.v1"]);
});

test("CreatePlanForGoal rejects non-draft goal", async () => {
  const { deps, goal } = await seedGoalAndPlan();
  await assert.rejects(
    () => createPlanForGoal(deps, { tenant_id: TENANT, goal_id: goal.goal_id, created_by: USER }),
    (err: unknown) => err instanceof DomainError && err.code === "INVALID_STATE_TRANSITION" && err.status === 409,
  );
});

test("CreateTask validates tenant and plan-goal binding", async () => {
  const { deps, goal, plan } = await seedGoalAndPlan();
  const t = await createTask(deps, {
    tenant_id: TENANT,
    goal_id: goal.goal_id,
    plan_id: plan.plan_id,
    title: "Task 1",
    success_criteria: [...criteria],
    created_by: USER,
  });
  assert.equal(t.task.status, "pending");
  assert.equal(t.task.plan_id, plan.plan_id);

  // tenant mismatch (goal not visible in other tenant)
  await assert.rejects(
    () => createTask(deps, {
      tenant_id: "tenant_b",
      goal_id: goal.goal_id,
      plan_id: plan.plan_id,
      title: "x",
      success_criteria: [...criteria],
      created_by: USER,
    }),
    (err: unknown) => err instanceof DomainError && err.code === "NOT_FOUND" && err.status === 404,
  );

  // plan-goal mismatch
  const otherGoal = await createGoal(deps, { tenant_id: TENANT, title: "G2", success_criteria: [...criteria], created_by: USER });
  await assert.rejects(
    () => createTask(deps, {
      tenant_id: TENANT,
      goal_id: otherGoal.goal.goal_id,
      plan_id: plan.plan_id,
      title: "x",
      success_criteria: [...criteria],
      created_by: USER,
    }),
    (err: unknown) => err instanceof DomainError && err.code === "VALIDATION_ERROR",
  );
});

test("AttachEvidence stores evidence and emits outbox (tenant scoped)", async () => {
  const { deps, goal, plan } = await seedGoalAndPlan();
  const t = await createTask(deps, {
    tenant_id: TENANT,
    goal_id: goal.goal_id,
    plan_id: plan.plan_id,
    title: "Task 1",
    success_criteria: [...criteria],
    created_by: USER,
  });

  const ev = await attachEvidence(deps, {
    tenant_id: TENANT,
    task_id: t.task.task_id,
    kind: "manual_attestation",
    source: "user",
    payload: { attested: true, criterion_id: "c1" },
    created_by: USER,
  });
  assert.equal(ev.evidence.task_id, t.task.task_id);
  assert.equal(ev.evidence.kind, "manual_attestation");
  assert.ok(deps.outbox.events.some((e) => e.event_type === "axyron.task.evidence_attached.v1"));

  // tenant mismatch
  await assert.rejects(
    () => attachEvidence(deps, {
      tenant_id: "tenant_b",
      task_id: t.task.task_id,
      kind: "note",
      source: "x",
      payload: { text: "hi" },
      created_by: USER,
    }),
    (err: unknown) => err instanceof DomainError && err.code === "NOT_FOUND",
  );
});

test("EvaluateTask: evidence required when missing, then succeeds when evidence attached", async () => {
  const { deps, goal, plan } = await seedGoalAndPlan();
  const t = await createTask(deps, {
    tenant_id: TENANT,
    goal_id: goal.goal_id,
    plan_id: plan.plan_id,
    title: "Task 1",
    success_criteria: [...criteria],
    created_by: USER,
  });

  // Move task to running (direct repo setup; transition rules are domain's responsibility).
  const running: Task = { ...t.task, status: "running", updated_at: t.task.updated_at, version: 2 };
  await deps.tasks.save(running);

  await assert.rejects(
    () => evaluateTask(deps, { tenant_id: TENANT, task_id: t.task.task_id, evaluated_by: USER }),
    (err: unknown) => err instanceof DomainError && err.code === "EVIDENCE_REQUIRED" && err.status === 409,
  );

  await attachEvidence(deps, {
    tenant_id: TENANT,
    task_id: t.task.task_id,
    kind: "manual_attestation",
    source: "user",
    payload: { attested: true, criterion_id: "c1" },
    created_by: USER,
  });

  const evaluated = await evaluateTask(deps, { tenant_id: TENANT, task_id: t.task.task_id, evaluated_by: USER });
  assert.equal(evaluated.task.status, "succeeded");
  assert.equal(evaluated.evaluation.status, "satisfied");
  assert.ok(deps.outbox.events.some((e) => e.event_type === "axyron.task.evaluated.v1"));
});

test("EvaluateTask: explicit denial fails running task", async () => {
  const { deps, goal, plan } = await seedGoalAndPlan();
  const t = await createTask(deps, {
    tenant_id: TENANT,
    goal_id: goal.goal_id,
    plan_id: plan.plan_id,
    title: "Task 1",
    success_criteria: [...criteria],
    created_by: USER,
  });
  await deps.tasks.save({ ...t.task, status: "running", version: 2 });
  await attachEvidence(deps, {
    tenant_id: TENANT,
    task_id: t.task.task_id,
    kind: "manual_attestation",
    source: "user",
    payload: { attested: false, criterion_id: "c1", denied: true },
    created_by: USER,
  });

  const evaluated = await evaluateTask(deps, { tenant_id: TENANT, task_id: t.task.task_id, evaluated_by: USER });
  assert.equal(evaluated.task.status, "failed");
  assert.equal(evaluated.evaluation.status, "pending");
});

test("EvaluateTask rejects invalid transition (not running/succeeded)", async () => {
  const { deps, goal, plan } = await seedGoalAndPlan();
  const t = await createTask(deps, {
    tenant_id: TENANT,
    goal_id: goal.goal_id,
    plan_id: plan.plan_id,
    title: "Task 1",
    success_criteria: [...criteria],
    created_by: USER,
  });
  // task is pending - cannot be evaluated as succeeded
  await attachEvidence(deps, {
    tenant_id: TENANT,
    task_id: t.task.task_id,
    kind: "manual_attestation",
    source: "user",
    payload: { attested: true, criterion_id: "c1" },
    created_by: USER,
  });
  await assert.rejects(
    () => evaluateTask(deps, { tenant_id: TENANT, task_id: t.task.task_id, evaluated_by: USER }),
    (err: unknown) => err instanceof DomainError && err.code === "INVALID_STATE_TRANSITION",
  );
});

test("EvaluateGoal completes when tasks and goal criteria satisfied", async () => {
  const { deps, goal, plan } = await seedGoalAndPlan();
  const t = await createTask(deps, {
    tenant_id: TENANT,
    goal_id: goal.goal_id,
    plan_id: plan.plan_id,
    title: "Task 1",
    success_criteria: [...criteria],
    created_by: USER,
  });
  // mark task as verified (terminal success)
  await deps.tasks.save({ ...t.task, status: "verified", version: 2 });
  // move goal to in_progress (valid path: planned -> in_progress)
  const g = await deps.goals.getById(TENANT, goal.goal_id);
  assert.ok(g);
  await deps.goals.save({ ...g, status: "in_progress", version: g.version + 1 });

  // goal criteria needs evidence
  await attachEvidence(deps, {
    tenant_id: TENANT,
    goal_id: goal.goal_id,
    kind: "manual_attestation",
    source: "user",
    payload: { attested: true, criterion_id: "c1" },
    created_by: USER,
  });

  const res = await evaluateGoal(deps, { tenant_id: TENANT, goal_id: goal.goal_id, evaluated_by: USER });
  assert.equal(res.goal.status, "completed");
  assert.equal(res.task_summary.satisfied, 1);
  assert.ok(deps.outbox.events.some((e) => e.event_type === "axyron.goal.evaluated.v1"));
});

test("EvaluateGoal fails when a task failed", async () => {
  const { deps, goal, plan } = await seedGoalAndPlan();
  const t = await createTask(deps, {
    tenant_id: TENANT,
    goal_id: goal.goal_id,
    plan_id: plan.plan_id,
    title: "Task 1",
    success_criteria: [...criteria],
    created_by: USER,
  });
  await deps.tasks.save({ ...t.task, status: "failed", version: 2 });
  const g = await deps.goals.getById(TENANT, goal.goal_id);
  assert.ok(g);
  await deps.goals.save({ ...g, status: "in_progress", version: g.version + 1 });

  const res = await evaluateGoal(deps, { tenant_id: TENANT, goal_id: goal.goal_id, evaluated_by: USER });
  assert.equal(res.goal.status, "failed");
});

test("EvaluateGoal throws EVIDENCE_REQUIRED when tasks pending", async () => {
  const { deps, goal, plan } = await seedGoalAndPlan();
  await createTask(deps, {
    tenant_id: TENANT,
    goal_id: goal.goal_id,
    plan_id: plan.plan_id,
    title: "Task 1",
    success_criteria: [...criteria],
    created_by: USER,
  });
  const g = await deps.goals.getById(TENANT, goal.goal_id);
  assert.ok(g);
  await deps.goals.save({ ...g, status: "in_progress", version: g.version + 1 });

  await assert.rejects(
    () => evaluateGoal(deps, { tenant_id: TENANT, goal_id: goal.goal_id, evaluated_by: USER }),
    (err: unknown) => err instanceof DomainError && err.code === "EVIDENCE_REQUIRED",
  );
});

test("RequestApproval creates pending approval with binding hash and policy reason", async () => {
  const { deps, goal } = await seedGoalAndPlan();
  const res = await requestApproval(deps, {
    tenant_id: TENANT,
    goal_id: goal.goal_id,
    reason: "needs review",
    requested_by: USER,
    action: "goal.complete",
    risk_level: "high",
  });
  assert.equal(res.approval.status, "pending");
  assert.equal(res.policy_reason, "approval required by policy");
  assert.match(res.binding_hash, /^sha256:[a-f0-9]{64}$/);
  assert.ok(deps.outbox.events.some((e) => e.event_type === "axyron.approval.requested.v1"));

  // tenant mismatch
  await assert.rejects(
    () => requestApproval(deps, {
      tenant_id: "tenant_b",
      goal_id: goal.goal_id,
      reason: "x",
      requested_by: USER,
      action: "goal.complete",
    }),
    (err: unknown) => err instanceof DomainError && err.code === "NOT_FOUND",
  );
});

test("ReplanGoal replans failed goal: supersedes active plan and moves goal to planned", async () => {
  const { deps, goal, plan } = await seedGoalAndPlan();
  // move goal to failed via valid transitions: planned -> in_progress -> evaluating -> failed
  const g1 = await deps.goals.getById(TENANT, goal.goal_id);
  assert.ok(g1);
  await deps.goals.save({ ...g1, status: "in_progress", version: g1.version + 1 });
  const g2 = await deps.goals.getById(TENANT, goal.goal_id);
  assert.ok(g2);
  await deps.goals.save({ ...g2, status: "evaluating", version: g2.version + 1 });
  const g3 = await deps.goals.getById(TENANT, goal.goal_id);
  assert.ok(g3);
  await deps.goals.save({ ...g3, status: "failed", version: g3.version + 1 });

  const res = await replanGoal(deps, {
    tenant_id: TENANT,
    goal_id: goal.goal_id,
    requested_by: USER,
    summary: "new attempt",
  });

  assert.equal(res.goal.status, "planned");
  assert.equal(res.new_plan.status, "active");
  assert.equal(res.new_plan.version, 2);
  assert.deepEqual(res.superseded_plan_ids, [plan.plan_id]);

  const oldPlan = await deps.plans.getById(TENANT, plan.plan_id);
  assert.equal(oldPlan?.status, "superseded");
  assert.ok(deps.outbox.events.some((e) => e.event_type === "axyron.goal.replanned.v1"));
});

test("ReplanGoal rejects invalid source status and tenant mismatch", async () => {
  const { deps, goal } = await seedGoalAndPlan();
  // goal is planned (not failed/blocked/evaluating)
  await assert.rejects(
    () => replanGoal(deps, { tenant_id: TENANT, goal_id: goal.goal_id, requested_by: USER }),
    (err: unknown) => err instanceof DomainError && err.code === "INVALID_STATE_TRANSITION",
  );

  await assert.rejects(
    () => replanGoal(deps, { tenant_id: "tenant_b", goal_id: goal.goal_id, requested_by: USER }),
    (err: unknown) => err instanceof DomainError && err.code === "NOT_FOUND",
  );
});
