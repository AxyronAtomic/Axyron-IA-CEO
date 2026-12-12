import type {
  ApprovalRequestId,
  ApprovalStatus,
  EvidenceId,
  GoalId,
  GoalStatus,
  PlanId,
  PlanStatus,
  Priority,
  RiskLevel,
  TaskId,
  TaskStatus,
  TenantId,
  UserId,
} from "./primitives.ts";
import type { SuccessCriterion } from "./criteria.ts";

export interface Goal {
  tenant_id: TenantId;
  goal_id: GoalId;
  title: string;
  description?: string;
  status: GoalStatus;
  priority: Priority;
  risk_level: RiskLevel;
  success_criteria: SuccessCriterion[];
  created_by: UserId;
  created_at: string;
  updated_at: string;
  version: number;
  /** Set only when the goal reached `completed` through a validated evaluation. */
  completed_at?: string;
}

export interface Plan {
  tenant_id: TenantId;
  plan_id: PlanId;
  goal_id: GoalId;
  version: number;
  status: PlanStatus;
  summary?: string;
  created_by: UserId;
  created_at: string;
  updated_at: string;
}

export interface Task {
  tenant_id: TenantId;
  task_id: TaskId;
  plan_id: PlanId;
  goal_id: GoalId;
  title: string;
  description?: string;
  status: TaskStatus;
  priority: Priority;
  risk_level: RiskLevel;
  success_criteria: SuccessCriterion[];
  assigned_agent_id?: string;
  created_by: UserId;
  created_at: string;
  updated_at: string;
  version: number;
}

export type EvidenceKind = "manual_attestation" | "artifact" | "task_status" | "note" | "http_check" | "metric";

export interface Evidence {
  tenant_id: TenantId;
  evidence_id: EvidenceId;
  task_id?: TaskId;
  goal_id?: GoalId;
  kind: EvidenceKind;
  source: string;
  payload: Record<string, unknown>;
  created_by: UserId;
  created_at: string;
}

export interface ApprovalRequest {
  tenant_id: TenantId;
  approval_request_id: ApprovalRequestId;
  goal_id?: GoalId;
  task_id?: TaskId;
  status: ApprovalStatus;
  reason: string;
  requested_by: UserId;
  decided_by?: UserId;
  decision_reason?: string;
  created_at: string;
  updated_at: string;
  /** Optional expiry; approval decisions are rejected after it. */
  expires_at?: string;
}

export interface CriterionEvaluationResult {
  criterion_id: string;
  type: SuccessCriterion["type"];
  satisfied: boolean;
  reason: string;
  evidence_ids: string[];
}

export interface GoalEvaluation {
  goal_id: GoalId;
  status: "satisfied" | "pending" | "blocked";
  criteria: CriterionEvaluationResult[];
}

export interface TaskEvaluation {
  task_id: TaskId;
  status: "satisfied" | "pending" | "blocked";
  criteria: CriterionEvaluationResult[];
}
