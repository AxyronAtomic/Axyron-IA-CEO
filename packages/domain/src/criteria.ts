import { DomainError } from "./primitives.ts";
import type { Evidence, CriterionEvaluationResult, TaskEvaluation, GoalEvaluation } from "./entities.ts";
import type { TaskStatus } from "./primitives.ts";

export interface SuccessCriterion {
  id: string;
  type: "artifact_exists" | "task_status" | "manual_approval" | "http_check" | "metric_threshold" | "manual_attestation";
  description: string;
  required: boolean;
  config?: Record<string, unknown>;
}

export function validateSuccessCriteria(value: unknown): SuccessCriterion[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new DomainError("VALIDATION_ERROR", "success_criteria must be a non-empty array", 400);
  }
  const allowed = new Set(["artifact_exists", "task_status", "manual_approval", "http_check", "metric_threshold", "manual_attestation"]);
  return value.map((item, idx) => {
    if (!item || typeof item !== "object") throw new DomainError("VALIDATION_ERROR", `success_criteria[${idx}] must be object`, 400);
    const c = item as Record<string, unknown>;
    const id = c["id"];
    const type = c["type"];
    const description = c["description"];
    const required = c["required"];
    if (typeof id !== "string" || !id) throw new DomainError("VALIDATION_ERROR", `success_criteria[${idx}].id required`, 400);
    if (typeof type !== "string" || !allowed.has(type)) throw new DomainError("VALIDATION_ERROR", `success_criteria[${idx}].type invalid`, 400);
    if (typeof description !== "string" || !description) throw new DomainError("VALIDATION_ERROR", `success_criteria[${idx}].description required`, 400);
    if (typeof required !== "boolean") throw new DomainError("VALIDATION_ERROR", `success_criteria[${idx}].required boolean required`, 400);
    const base: SuccessCriterion = { id, type: type as SuccessCriterion["type"], description, required };
    if (c["config"] !== undefined) {
      if (!c["config"] || typeof c["config"] !== "object" || Array.isArray(c["config"])) {
        throw new DomainError("VALIDATION_ERROR", `success_criteria[${idx}].config must be object when provided`, 400);
      }
      base.config = c["config"] as Record<string, unknown>;
    }
    return base;
  });
}

export interface CriterionEvaluationContext {
  evidence: Evidence[];
  /** Optional lookup for task_status criteria. */
  tasksById?: Record<string, { status: TaskStatus } | undefined>;
  /** Optional explicit attestations/approvals keyed by criterion id. */
  manualAttestations?: Record<string, boolean | undefined>;
  manualApprovals?: Record<string, boolean | undefined>;
}

export function evaluateCriterion(
  criterion: SuccessCriterion,
  ctx: CriterionEvaluationContext,
): CriterionEvaluationResult {
  const matchingEvidence = ctx.evidence.filter((e) => matchesCriterion(criterion, e));
  switch (criterion.type) {
    case "manual_attestation": {
      const explicit = ctx.manualAttestations?.[criterion.id];
      if (explicit === true) {
        return result(criterion, true, "manual attestation granted", matchingEvidence);
      }
      if (explicit === false) {
        return result(criterion, false, "manual attestation denied", matchingEvidence);
      }
      // Minimal: evidence kind manual_attestation with attested !== false satisfies.
      const ok = matchingEvidence.some((e) => e.kind === "manual_attestation" && e.payload["attested"] !== false);
      return result(criterion, ok, ok ? "manual attestation evidence present" : "manual attestation evidence missing", matchingEvidence);
    }
    case "task_status": {
      // Config can specify task_id and expected_status/es.
      const configTaskId = typeof criterion.config?.["task_id"] === "string" ? (criterion.config["task_id"] as string) : undefined;
      const expected = normalizeExpectedStatuses(criterion.config?.["expected_status"]);
      if (configTaskId && ctx.tasksById) {
        const task = ctx.tasksById[configTaskId];
        if (!task) return result(criterion, false, `task ${configTaskId} not found`, matchingEvidence);
        const ok = expected.includes(task.status);
        return result(criterion, ok, ok ? `task ${configTaskId} status ${task.status}` : `task ${configTaskId} status ${task.status} not in expected`, matchingEvidence);
      }
      // Minimal fallback: evidence of kind task_status with matching status.
      const ok = matchingEvidence.some((e) => {
        if (e.kind !== "task_status") return false;
        const status = e.payload["status"];
        const taskId = e.payload["task_id"];
        if (configTaskId && taskId !== configTaskId) return false;
        return typeof status === "string" && (expected as string[]).includes(status);
      });
      return result(criterion, ok, ok ? "task_status evidence satisfies criterion" : "task_status evidence missing or mismatched", matchingEvidence);
    }
    case "artifact_exists": {
      const expectedPath = typeof criterion.config?.["path"] === "string" ? (criterion.config["path"] as string) : undefined;
      const ok = matchingEvidence.some((e) => {
        if (e.kind !== "artifact") return false;
        if (!expectedPath) return true;
        return e.payload["path"] === expectedPath;
      });
      return result(criterion, ok, ok ? "artifact evidence present" : "artifact evidence missing", matchingEvidence);
    }
    case "manual_approval": {
      const explicit = ctx.manualApprovals?.[criterion.id];
      if (explicit === true) return result(criterion, true, "manual approval granted", matchingEvidence);
      if (explicit === false) return result(criterion, false, "manual approval denied", matchingEvidence);
      const ok = matchingEvidence.some((e) => e.kind === "manual_attestation" && e.payload["approved"] === true);
      return result(criterion, ok, ok ? "manual approval evidence present" : "manual approval missing", matchingEvidence);
    }
    case "http_check":
    case "metric_threshold": {
      // Not implemented in C02 minimal core; deterministic "unsupported" so callers can gate.
      const ok = matchingEvidence.some((e) => e.payload["criterion_id"] === criterion.id && e.payload["satisfied"] === true);
      return result(criterion, ok, ok ? "evidence marks criterion satisfied" : `criterion type ${criterion.type} not evaluated (no supporting evidence)`, matchingEvidence);
    }
  }
}

export function evaluateCriteria(
  criteria: SuccessCriterion[],
  ctx: CriterionEvaluationContext,
): { satisfied: boolean; results: CriterionEvaluationResult[] } {
  const results = criteria.map((c) => evaluateCriterion(c, ctx));
  const satisfied = results.every((r) => {
    const criterion = criteria.find((c) => c.id === r.criterion_id);
    if (!criterion) return false;
    return criterion.required ? r.satisfied : true;
  });
  // Also: if there are no required criteria, satisfied means all (vacuously true) - but we require non-empty criteria.
  const required = criteria.filter((c) => c.required);
  const requiredSatisfied = required.every((c) => results.find((r) => r.criterion_id === c.id)?.satisfied === true);
  return { satisfied: requiredSatisfied, results };
}

export function evaluateTaskSuccess(
  taskId: string,
  criteria: SuccessCriterion[],
  ctx: CriterionEvaluationContext,
): TaskEvaluation {
  const { satisfied, results } = evaluateCriteria(criteria, ctx);
  const hasBlockingMissing = criteria.some((c) => c.required && !results.find((r) => r.criterion_id === c.id)?.satisfied);
  return {
    task_id: taskId,
    status: satisfied ? "satisfied" : (hasBlockingMissing ? "pending" : "pending"),
    criteria: results,
  };
}

export function evaluateGoalSuccess(
  goalId: string,
  criteria: SuccessCriterion[],
  ctx: CriterionEvaluationContext,
): GoalEvaluation {
  const { satisfied, results } = evaluateCriteria(criteria, ctx);
  const hasBlockingMissing = criteria.some((c) => c.required && !results.find((r) => r.criterion_id === c.id)?.satisfied);
  return {
    goal_id: goalId,
    status: satisfied ? "satisfied" : (hasBlockingMissing ? "pending" : "pending"),
    criteria: results,
  };
}

function normalizeExpectedStatuses(value: unknown): TaskStatus[] {
  if (typeof value === "string") return [value as TaskStatus];
  if (Array.isArray(value)) return value.filter((v): v is TaskStatus => typeof v === "string") as TaskStatus[];
  return ["succeeded", "verified"];
}

function matchesCriterion(criterion: SuccessCriterion, evidence: Evidence): boolean {
  // Evidence can target a criterion explicitly via payload.criterion_id.
  const cid = evidence.payload["criterion_id"];
  if (typeof cid === "string") return cid === criterion.id;
  // Otherwise allow kind-based matching for minimal flows.
  if (criterion.type === "manual_attestation") return evidence.kind === "manual_attestation";
  if (criterion.type === "task_status") return evidence.kind === "task_status";
  if (criterion.type === "artifact_exists") return evidence.kind === "artifact";
  if (criterion.type === "manual_approval") return evidence.kind === "manual_attestation" || evidence.kind === "note";
  return false;
}

function result(
  criterion: SuccessCriterion,
  satisfied: boolean,
  reason: string,
  evidence: Evidence[],
): CriterionEvaluationResult {
  return {
    criterion_id: criterion.id,
    type: criterion.type,
    satisfied,
    reason,
    evidence_ids: evidence.map((e) => e.evidence_id),
  };
}
