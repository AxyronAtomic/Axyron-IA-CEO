import {
  DomainError,
  assertTaskTransition,
  buildOutboxEventForType,
  evaluateTaskSuccess,
} from "@axyron/domain";
import type { Evidence, Task, TaskEvaluation } from "@axyron/domain";
import type { ClockPort, EvidenceRepositoryPort, IdPort, OutboxPort, TaskRepositoryPort, UnitOfWorkPort } from "../ports.ts";
import { PRODUCER, assertFound, assertTaskTenant } from "./shared.ts";

export interface EvaluateTaskDeps {
  tasks: TaskRepositoryPort;
  evidence: EvidenceRepositoryPort;
  outbox: OutboxPort;
  clock: ClockPort;
  ids: IdPort;
  uow: UnitOfWorkPort;
}

export interface EvaluateTaskResult {
  task: Task;
  evaluation: TaskEvaluation;
}

function hasExplicitDenial(task: Task, evidence: Evidence[]): boolean {
  const requiredIds = new Set(task.success_criteria.filter((c) => c.required).map((c) => c.id));
  return evidence.some((e) => {
    const cid = e.payload["criterion_id"];
    if (typeof cid !== "string" || !requiredIds.has(cid)) return false;
    if (e.payload["attested"] === false) return true;
    if (e.payload["approved"] === false) return true;
    if (e.payload["denied"] === true) return true;
    return false;
  });
}

export async function evaluateTask(deps: EvaluateTaskDeps, input: {
  tenant_id: string;
  task_id: string;
  evaluated_by: string;
}): Promise<EvaluateTaskResult> {
  const now = deps.clock.nowIso();

  return deps.uow.run(async () => {
    const task = assertFound(await deps.tasks.getById(input.tenant_id, input.task_id), "task");
    assertTaskTenant(task, input.tenant_id);

    const evidence = await deps.evidence.listByTask(input.tenant_id, input.task_id);
    const evaluation = evaluateTaskSuccess(task.task_id, task.success_criteria, { evidence });

    if (!evaluation.status || (evaluation.status !== "satisfied" && evaluation.status !== "pending")) {
      throw new DomainError("INTERNAL_ERROR", "unexpected evaluation status", 500);
    }

    let nextStatus: Task["status"];
    if (evaluation.status === "satisfied") {
      // Explicit rule: running -> succeeded, succeeded -> verified.
      if (task.status === "running") nextStatus = "succeeded";
      else if (task.status === "succeeded") nextStatus = "verified";
      else {
        throw new DomainError(
          "INVALID_STATE_TRANSITION",
          `Task cannot be evaluated as succeeded from status ${task.status}`,
          409,
        );
      }
    } else {
      // Not satisfied. Explicit denial => failed (from running). Otherwise evidence missing.
      const denied = hasExplicitDenial(task, evidence);
      if (denied) {
        if (task.status !== "running") {
          throw new DomainError(
            "INVALID_STATE_TRANSITION",
            `Task cannot be marked failed from status ${task.status}`,
            409,
          );
        }
        nextStatus = "failed";
      } else {
        throw new DomainError(
          "EVIDENCE_REQUIRED",
          "Task success criteria are not satisfied; required evidence is missing",
          409,
          { task_id: task.task_id, criteria: evaluation.criteria },
        );
      }
    }

    assertTaskTransition(task.status, nextStatus);
    const updated: Task = {
      ...task,
      status: nextStatus,
      updated_at: now,
      version: task.version + 1,
    };

    const event = buildOutboxEventForType({
      tenant_id: input.tenant_id,
      producer: PRODUCER,
      event_type: "axyron.task.evaluated.v1",
      subject_kind: "task",
      subject_id: task.task_id,
      occurred_at: now,
      payload: {
        task_id: task.task_id,
        goal_id: task.goal_id,
        tenant_id: task.tenant_id,
        from_status: task.status,
        to_status: nextStatus,
        satisfied: evaluation.status === "satisfied",
        criteria: evaluation.criteria,
        evaluated_by: input.evaluated_by,
      },
    });

    await deps.tasks.save(updated);
    await deps.outbox.append([event]);

    return { task: updated, evaluation };
  });
}
