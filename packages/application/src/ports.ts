import type {
  ApprovalRequest,
  Evidence,
  Goal,
  OutboxEventRecord,
  Plan,
  Task,
} from "@axyron/domain";

export interface ClockPort {
  nowIso(): string;
}

export interface IdPort {
  newId(prefix: string): string;
}

export interface OutboxPort {
  append(events: OutboxEventRecord[]): Promise<void>;
}

export interface GoalRepositoryPort {
  getById(tenantId: string, goalId: string): Promise<Goal | null>;
  save(goal: Goal): Promise<void>;
}

export interface PlanRepositoryPort {
  getById(tenantId: string, planId: string): Promise<Plan | null>;
  listByGoal(tenantId: string, goalId: string): Promise<Plan[]>;
  save(plan: Plan): Promise<void>;
}

export interface TaskRepositoryPort {
  getById(tenantId: string, taskId: string): Promise<Task | null>;
  listByPlan(tenantId: string, planId: string): Promise<Task[]>;
  listByGoal(tenantId: string, goalId: string): Promise<Task[]>;
  save(task: Task): Promise<void>;
}

export interface EvidenceRepositoryPort {
  listByTask(tenantId: string, taskId: string): Promise<Evidence[]>;
  listByGoal(tenantId: string, goalId: string): Promise<Evidence[]>;
  save(evidence: Evidence): Promise<void>;
}

export interface ApprovalRepositoryPort {
  getById(tenantId: string, approvalRequestId: string): Promise<ApprovalRequest | null>;
  save(request: ApprovalRequest): Promise<void>;
}

export interface PolicyPort {
  /** Returns reason if approval is required; null if not required. */
  requiresApproval(input: {
    tenant_id: string;
    action: string;
    risk_level: "low" | "medium" | "high";
    entity_kind: "goal" | "plan" | "task";
    entity_id: string;
  }): Promise<string | null>;
}

export interface UnitOfWorkPort {
  /** Executes fn within a transaction boundary. Implementation may be no-op for in-memory tests. */
  run<T>(fn: () => Promise<T>): Promise<T>;
}
