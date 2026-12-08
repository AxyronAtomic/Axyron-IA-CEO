import {
  buildOutboxEventForType,
  validateAttachEvidenceCommand,
} from "@axyron/domain";
import type { AttachEvidenceCommand, Evidence } from "@axyron/domain";
import type { ClockPort, EvidenceRepositoryPort, GoalRepositoryPort, IdPort, OutboxPort, TaskRepositoryPort, UnitOfWorkPort } from "../ports.ts";
import { PRODUCER, assertFound, assertGoalTenant, assertTaskTenant } from "./shared.ts";

export interface AttachEvidenceDeps {
  tasks: TaskRepositoryPort;
  goals: GoalRepositoryPort;
  evidence: EvidenceRepositoryPort;
  outbox: OutboxPort;
  clock: ClockPort;
  ids: IdPort;
  uow: UnitOfWorkPort;
}

export interface AttachEvidenceResult {
  evidence: Evidence;
}

export async function attachEvidence(
  deps: AttachEvidenceDeps,
  cmd: AttachEvidenceCommand,
): Promise<AttachEvidenceResult> {
  const normalized = validateAttachEvidenceCommand(cmd);
  const now = deps.clock.nowIso();

  return deps.uow.run(async () => {
    if (cmd.task_id) {
      const task = assertFound(await deps.tasks.getById(cmd.tenant_id, cmd.task_id), "task");
      assertTaskTenant(task, cmd.tenant_id);
    }
    if (cmd.goal_id) {
      const goal = assertFound(await deps.goals.getById(cmd.tenant_id, cmd.goal_id), "goal");
      assertGoalTenant(goal, cmd.tenant_id);
    }

    const evidence: Evidence = {
      tenant_id: cmd.tenant_id,
      evidence_id: deps.ids.newId("evidence"),
      kind: cmd.kind as Evidence["kind"],
      source: cmd.source,
      payload: normalized.payload,
      created_by: cmd.created_by,
      created_at: now,
      ...(cmd.task_id !== undefined ? { task_id: cmd.task_id } : {}),
      ...(cmd.goal_id !== undefined ? { goal_id: cmd.goal_id } : {}),
    };

    const event = buildOutboxEventForType({
      tenant_id: cmd.tenant_id,
      producer: PRODUCER,
      event_type: "axyron.task.evidence_attached.v1",
      subject_kind: cmd.task_id ? "task" : "goal",
      subject_id: (cmd.task_id ?? cmd.goal_id) as string,
      occurred_at: now,
      payload: {
        evidence_id: evidence.evidence_id,
        tenant_id: evidence.tenant_id,
        task_id: evidence.task_id ?? null,
        goal_id: evidence.goal_id ?? null,
        kind: evidence.kind,
        source: evidence.source,
      },
    });

    await deps.evidence.save(evidence);
    await deps.outbox.append([event]);
    return { evidence };
  });
}
