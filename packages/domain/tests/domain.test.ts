import test from "node:test";
import assert from "node:assert/strict";

import {
  assertGoalTransition,
  assertPlanTransition,
  assertTaskTransition,
  assertTenantId,
  canTransitionGoal,
  canTransitionPlan,
  canTransitionTask,
  canonicalJson,
  DomainError,
  payloadHash,
  requireTenantMatch,
  validateSuccessCriteria,
} from "../src/index.ts";

test("goal state transitions: allows valid and rejects invalid", () => {
  assert.equal(canTransitionGoal("draft", "planned"), true);
  assert.equal(canTransitionGoal("planned", "in_progress"), true);
  assert.equal(canTransitionGoal("draft", "completed"), false);

  assert.doesNotThrow(() => assertGoalTransition("evaluating", "completed"));
  assert.throws(
    () => assertGoalTransition("completed", "in_progress"),
    (err: unknown) => err instanceof DomainError && err.code === "INVALID_STATE_TRANSITION",
  );
});

test("plan and task state transitions: basic guards", () => {
  assert.equal(canTransitionPlan("draft", "active"), true);
  assert.equal(canTransitionPlan("active", "completed"), true);
  assert.equal(canTransitionPlan("completed", "active"), false);
  assert.throws(() => assertPlanTransition("completed", "active"), DomainError);

  assert.equal(canTransitionTask("pending", "ready"), true);
  assert.equal(canTransitionTask("running", "succeeded"), true);
  assert.equal(canTransitionTask("pending", "succeeded"), false);
  assert.throws(() => assertTaskTransition("pending", "succeeded"), DomainError);
});

test("tenant guard helpers", () => {
  assert.doesNotThrow(() => assertTenantId("tenant_123"));
  assert.throws(() => assertTenantId(""), DomainError);
  assert.throws(() => assertTenantId(undefined), DomainError);

  assert.doesNotThrow(() => requireTenantMatch("t1", "t1", "goal"));
  assert.throws(
    () => requireTenantMatch("t1", "t2", "goal"),
    (err: unknown) => err instanceof DomainError && err.code === "NOT_FOUND" && err.status === 404,
  );
});

test("canonicalJson and payloadHash are deterministic", () => {
  const a = { b: 1, a: 2, nested: { z: true, y: "ok" } };
  const b = { nested: { y: "ok", z: true }, a: 2, b: 1 };
  assert.equal(canonicalJson(a), canonicalJson(b));
  assert.equal(payloadHash(a), payloadHash(b));
  assert.match(payloadHash(a), /^sha256:[a-f0-9]{64}$/);
});

test("validateSuccessCriteria validates required structure", () => {
  const criteria = validateSuccessCriteria([
    { id: "c1", type: "manual_attestation", description: "Evidence recorded", required: true },
    { id: "c2", type: "task_status", description: "Task done", required: false },
  ]);
  assert.equal(criteria.length, 2);
  assert.equal(criteria[0]?.id, "c1");

  assert.throws(() => validateSuccessCriteria([]), DomainError);
  assert.throws(() => validateSuccessCriteria([{ id: "x" }]), DomainError);
  assert.throws(
    () => validateSuccessCriteria([{ id: "c1", type: "nope", description: "x", required: true }]),
    DomainError,
  );
});
