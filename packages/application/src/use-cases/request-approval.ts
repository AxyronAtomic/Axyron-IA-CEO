import {
  DomainError,
  buildOutboxEventForType,
  payloadHash,
  validateRequestApprovalCommand,
} from "@axyron/domain";
import type { ApprovalRequest, RequestApprovalCommand } from "@axyron/domain";
import type {
  ApprovalRepositoryPort,
  ClockPort,
  GoalRepositoryPort,
  IdPort,
  OutboxPort,
  PolicyPort,
  TaskRepositoryPort,
  UnitOfWorkPort,
} from "../ports.ts";
import { PRODUCER, assertFound, assertGoalTenant, assertTaskTenant } from "./shared.ts";

export interface RequestApprovalDeps {
  approvals: ApprovalRepositoryPort;
  goals: GoalRepositoryPort;
  tasks: TaskRepositoryPort;
  policy: PolicyPort;
  outbox: OutboxPort;
  clock: ClockPort;
  ids: IdPort;
  uow: UnitOfWorkPort;
}

export interface RequestApprovalInput extends RequestApprovalCommand {
  /** Action name used for policy evaluation and binding. */
  action: string;
  /** Risk level used for policy evaluation; defaults to "medium" when omitted. */
  risk_level?: "low" | "medium" | "high";
  /** Optional ISO expiry for the approval request. */
  expires_at?: string;
}

export interface RequestApprovalResult {
  approval: ApprovalRequest;
  policy_reason: string | null;
  binding_hash: string;
}

export async function requestApproval(
  deps: RequestApprovalDeps,
  input: RequestApprovalInput,
): Promise<RequestApprovalResult> {
  validateRequestApprovalCommand(input);
  if (!input.action || typeof input.action !== "string" || input.action.trim().length === 0) {
    throw new DomainError("VALIDATION_ERROR", "action is required", 400);
  }
  const riskLevel = input.risk_level ?? "medium";
  if (!["low", "medium", "high"].includes(riskLevel)) {
    throw new DomainError("VALIDATION_ERROR", "risk_level is invalid", 400);
  }
  if (input.expires_at !== undefined) {
    if (typeof input.expires_at !== "string" || Number.isNaN(new Date(input.expires_at).getTime())) {
      throw new DomainError("VALIDATION_ERROR", "expires_at must be a valid ISO date", 400);
    }
  }

  const now = deps.clock.nowIso();

  return deps.uow.run(async () => {
    // Resolve and validate referenced entity.
    let entityKind: "goal" | "task";
    let entityId: string;
    if (input.task_id) {
      const task = assertFound(await deps.tasks.getById(input.tenant_id, input.task_id), "task");
      assertTaskTenant(task, input.tenant_id);
      entityKind = "task";
      entityId = input.task_id;
    } else {
      const goal = assertFound(await deps.goals.getById(input.tenant_id, input.goal_id as string), "goal");
      assertGoalTenant(goal, input.tenant_id);
      entityKind = "goal";
      entityId = input.goal_id as string;
    }

    const policyReason = await deps.policy.requiresApproval({
      tenant_id: input.tenant_id,
      action: input.action,
      risk_level: riskLevel,
      entity_kind: entityKind,
      entity_id: entityId,
    });

    const bindingHash = payloadHash({
      tenant_id: input.tenant_id,
      entity_kind: entityKind,
      entity_id: entityId,
      action: input.action,
      reason: input.reason,
      requested_by: input.requested_by,
    });

    const approval: ApprovalRequest = {
      tenant_id: input.tenant_id,
      approval_request_id: deps.ids.newId("approval"),
      status: "pending",
      reason: input.reason,
      requested_by: input.requested_by,
      created_at: now,
      updated_at: now,
      ...(input.goal_id !== undefined ? { goal_id: input.goal_id } : {}),
      ...(input.task_id !== undefined ? { task_id: input.task_id } : {}),
      ...(input.expires_at !== undefined ? { expires_at: input.expires_at } : {}),
    };

    const event = buildOutboxEventForType({
      tenant_id: input.tenant_id,
      producer: PRODUCER,
      event_type: "axyron.approval.requested.v1",
      subject_kind: "approval",
      subject_id: approval.approval_request_id,
      occurred_at: now,
      payload: {
        approval_request_id: approval.approval_request_id,
        tenant_id: approval.tenant_id,
        goal_id: approval.goal_id ?? null,
        task_id: approval.task_id ?? null,
        action: input.action,
        risk_level: riskLevel,
        reason: approval.reason,
        requested_by: approval.requested_by,
        policy_reason: policyReason,
        binding_hash: bindingHash,
      },
    });

    await deps.approvals.save(approval);
    await deps.outbox.append([event]);

    return { approval, policy_reason: policyReason, binding_hash: bindingHash };
  });
}
