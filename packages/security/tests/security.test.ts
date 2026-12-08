import test from "node:test";
import assert from "node:assert/strict";

import {
  AuthError,
  assertTenantAccess,
  parseBearerAuthorization,
  LocalOwnerIdentityProvider,
  evaluate,
  evaluatePolicy,
  detectHighImpact,
  HIGH_IMPACT_CATEGORIES,
  createApprovalRequest,
  approveApprovalRequest,
  rejectApprovalRequest,
  expireApprovalRequest,
  buildApprovalRequest,
  computeApprovalPayloadHash,
  canonicalizeApprovalPayload,
  isApprovalExpired,
  assertApprovalPayloadBinding,
  assertApprovalTenantScope,
  assertApprovalRequestScope,
  type ApprovalStore,
  type ApprovalRequestRecord,
  type ApprovalDecisionRecord,
} from "../src/index.ts";
import { payloadHash } from "@axyron/domain";

function makeStore() {
  const requests = new Map<string, ApprovalRequestRecord>();
  const decisions: ApprovalDecisionRecord[] = [];
  const store: ApprovalStore = {
    async getRequest(tenantId, requestId) {
      const r = requests.get(requestId);
      if (!r || r.tenantId !== tenantId) return null;
      return { ...r, payload: structuredClone(r.payload) };
    },
    async saveRequest(request) {
      requests.set(request.id, { ...request, payload: structuredClone(request.payload) });
    },
    async saveDecisionAndUpdateRequest(decision, request) {
      const existing = requests.get(request.id);
      if (!existing || existing.tenantId !== request.tenantId) throw new Error("not found");
      decisions.push({ ...decision });
      requests.set(request.id, { ...request, payload: structuredClone(request.payload) });
    },
  };
  return { store, requests, decisions };
}

const auth = { tenantId: "tenant_a", actorId: "user_1", actorType: "human" as const };

test("auth primitives smoke: bearer parse and tenant guard", () => {
  assert.equal(parseBearerAuthorization("Bearer abc.def"), "abc.def");
  assert.equal(parseBearerAuthorization("Basic x"), null);
  assert.equal(assertTenantAccess({ tenantId: "t1", actorId: "u1", actorType: "human", authMode: "local-owner", subject: "a@b" }, "t1"), "t1");
  assert.throws(() => assertTenantAccess({ tenantId: "t1", actorId: "u1", actorType: "human", authMode: "local-owner", subject: "a@b" }, "t2"), (e: unknown) => e instanceof AuthError && e.code === "FORBIDDEN");
});

test("LocalOwnerIdentityProvider denies when token not configured or mismatched", async () => {
  const p = new LocalOwnerIdentityProvider({ token: undefined, tenantId: "t1", userId: "u1", email: "o@example.com" });
  assert.equal(await p.authenticateBearer("anything"), null);
  const p2 = new LocalOwnerIdentityProvider({ token: "secret", tenantId: "t1", userId: "u1", email: "o@example.com" });
  assert.equal(await p2.authenticateBearer("wrong"), null);
  const ok = await p2.authenticateBearer("secret");
  assert.equal(ok?.tenantId, "t1");
  assert.equal(ok?.actorId, "u1");
});

// --- Policy engine ---

test("evaluate denies when auth is missing", () => {
  const r = evaluate({ type: "task.create", tenantId: "tenant_a" }, { auth: null });
  assert.equal(r.decision, "deny");
  assert.equal(r.requiresApproval, false);
  assert.match(r.reasons.join(" "), /Authentication/);
});

test("evaluate denies cross-tenant access", () => {
  const r = evaluatePolicy(
    { type: "task.create", tenantId: "tenant_b", riskLevel: "low" },
    { auth, channel: "internal" },
  );
  assert.equal(r.decision, "deny");
  assert.match(r.reasons.join(" "), /Cross-tenant/);
  assert.deepEqual(r.matchedRules, ["deny.cross_tenant"]);
});

test("evaluate allows low-risk internal action in same tenant", () => {
  const r = evaluate(
    { type: "task.create", tenantId: "tenant_a", riskLevel: "low" },
    { auth, channel: "internal" },
  );
  assert.equal(r.decision, "allow");
  assert.equal(r.requiresApproval, false);
  assert.equal(r.highImpact, false);
  assert.equal(r.tenantId, "tenant_a");
});

test("evaluate allows low-risk internal action when tenantId omitted (assumes actor tenant)", () => {
  const r = evaluate({ type: "note.add", riskLevel: "low" }, { auth, channel: "internal" });
  assert.equal(r.decision, "allow");
  assert.equal(r.tenantId, "tenant_a");
});

test("evaluate requires approval for non-internal low-risk action (safe default)", () => {
  const r = evaluate({ type: "task.create", riskLevel: "low" }, { auth, channel: "external" });
  assert.equal(r.decision, "require_approval");
  assert.equal(r.requiresApproval, true);
});

test("evaluate requires approval for medium risk internal action", () => {
  const r = evaluate({ type: "task.update", riskLevel: "medium" }, { auth, channel: "internal" });
  assert.equal(r.decision, "require_approval");
  assert.equal(r.requiresApproval, true);
});

test("evaluate requires approval for high-impact payments/transfers/contracts", () => {
  const cases = [
    { type: "payment.execute" },
    { type: "billing.charge" },
    { type: "funds.transfer" },
    { type: "transfer.wire" },
    { type: "contract.sign" },
    { type: "agreement.accept" },
  ];
  for (const action of cases) {
    const r = evaluate({ ...action, riskLevel: "low" }, { auth, channel: "internal" });
    assert.equal(r.decision, "require_approval", `${action.type} should require approval`);
    assert.equal(r.highImpact, true, `${action.type} should be high impact`);
    assert.equal(r.requiresApproval, true);
  }
});

test("evaluate requires approval for irreversible deletion / ownership / sensitive publication / mass comms", () => {
  const cases = [
    { type: "data.purge", meta: {} },
    { type: "record.delete", meta: { irreversible: true } },
    { type: "resource.delete_permanent", meta: {} },
    { type: "project.transfer_ownership", meta: {} },
    { type: "ownership.change", meta: {} },
    { type: "content.publish_sensitive", meta: {} },
    { type: "publication.release", meta: { sensitive: true }, category: "sensitive_publication" as const },
    { type: "email.mass_send", meta: {} },
    { type: "notification.broadcast", meta: {} },
    { type: "communications.bulk", meta: { mass: true } },
  ];
  for (const c of cases) {
    const r = evaluate(
      { type: c.type, riskLevel: "low", metadata: c.meta, category: (c as any).category },
      { auth, channel: "internal" },
    );
    assert.equal(r.decision, "require_approval", `${c.type} should require approval`);
    assert.equal(r.highImpact, true, `${c.type} should be high impact`);
  }
});

test("evaluate treats explicit highImpact/riskLevel=high/category as high impact", () => {
  const r1 = evaluate({ type: "custom.op", highImpact: true }, { auth, channel: "internal" });
  assert.equal(r1.decision, "require_approval");
  assert.equal(r1.highImpact, true);

  const r2 = evaluate({ type: "custom.op", riskLevel: "high" }, { auth, channel: "internal" });
  assert.equal(r2.decision, "require_approval");
  assert.equal(r2.highImpact, true);

  const r3 = evaluate({ type: "custom.op", category: "payments" }, { auth, channel: "internal" });
  assert.equal(r3.decision, "require_approval");
  assert.equal(r3.highImpact, true);
});

test("detectHighImpact exposes matched rules and categories list", () => {
  assert.ok(HIGH_IMPACT_CATEGORIES.includes("payments"));
  const d = detectHighImpact({ type: "payment.execute" });
  assert.equal(d.highImpact, true);
  assert.ok(d.matchedRules.some((r) => r.includes("payments")));
  assert.ok(d.reasons.length > 0);
});

// --- Approval helpers ---

test("buildApprovalRequest computes payload hash binding using domain payloadHash", () => {
  const payload = { b: 2, a: 1, nested: { z: true, y: "ok" } };
  const req = buildApprovalRequest({
    tenantId: "tenant_a",
    subjectType: "task",
    subjectId: "task_1",
    actionType: "payment.execute",
    payload,
    riskLevel: "high",
    requestedBy: "user_1",
    requestId: "apr_fixed",
    createdAt: "2026-01-01T00:00:00.000Z",
    expiresAt: "2026-01-01T01:00:00.000Z",
  });
  assert.equal(req.id, "apr_fixed");
  assert.equal(req.status, "pending");
  assert.equal(req.payloadHash, payloadHash(payload));
  assert.equal(req.payloadHash, computeApprovalPayloadHash({ nested: { y: "ok", z: true }, a: 1, b: 2 }));
  assert.match(req.payloadHash, /^sha256:[a-f0-9]{64}$/);
  assert.equal(canonicalizeApprovalPayload(payload), canonicalizeApprovalPayload({ nested: { y: "ok", z: true }, a: 1, b: 2 }));
});

test("createApprovalRequest stores request via port", async () => {
  const { store, requests } = makeStore();
  const req = await createApprovalRequest(store, {
    tenantId: "tenant_a",
    subjectType: "action",
    subjectId: "act_1",
    actionType: "transfer.wire",
    payload: { amount: 100, currency: "USD" },
    riskLevel: "high",
    requestedBy: "user_1",
    expiresAt: "2099-01-01T00:00:00.000Z",
  });
  assert.equal(requests.size, 1);
  const stored = requests.get(req.id);
  assert.equal(stored?.tenantId, "tenant_a");
  assert.equal(stored?.status, "pending");
  assert.equal(stored?.payloadHash, payloadHash({ amount: 100, currency: "USD" }));
});

test("approveApprovalRequest approves pending request with valid tenant and payload hash", async () => {
  const { store, decisions } = makeStore();
  const req = await createApprovalRequest(store, {
    tenantId: "tenant_a",
    subjectType: "task",
    subjectId: "task_1",
    actionType: "contract.sign",
    payload: { contractId: "c1" },
    riskLevel: "high",
    requestedBy: "user_1",
    expiresAt: "2099-01-01T00:00:00.000Z",
  });

  const res = await approveApprovalRequest(store, {
    tenantId: "tenant_a",
    requestId: req.id,
    actorId: "approver_1",
    payloadHash: req.payloadHash,
    reason: "ok",
    decidedAt: "2026-01-01T00:30:00.000Z",
  });

  assert.equal(res.request.status, "approved");
  assert.equal(res.decision.decision, "approve");
  assert.equal(res.decision.actorId, "approver_1");
  assert.equal(res.decision.payloadHash, req.payloadHash);
  assert.equal(decisions.length, 1);
});

test("rejectApprovalRequest rejects pending request", async () => {
  const { store } = makeStore();
  const req = await createApprovalRequest(store, {
    tenantId: "tenant_a",
    subjectType: "task",
    subjectId: "task_1",
    actionType: "payment.execute",
    payload: { x: 1 },
    riskLevel: "high",
    requestedBy: "user_1",
    expiresAt: "2099-01-01T00:00:00.000Z",
  });
  const res = await rejectApprovalRequest(store, {
    tenantId: "tenant_a",
    requestId: req.id,
    actorId: "approver_1",
    payloadHash: req.payloadHash,
    reason: "nope",
  });
  assert.equal(res.request.status, "rejected");
  assert.equal(res.decision.decision, "reject");
});

test("approve/reject fails on payload hash mismatch (binding)", async () => {
  const { store } = makeStore();
  const req = await createApprovalRequest(store, {
    tenantId: "tenant_a",
    subjectType: "task",
    subjectId: "task_1",
    actionType: "payment.execute",
    payload: { amount: 100 },
    riskLevel: "high",
    requestedBy: "user_1",
    expiresAt: "2099-01-01T00:00:00.000Z",
  });

  await assert.rejects(
    () => approveApprovalRequest(store, {
      tenantId: "tenant_a",
      requestId: req.id,
      actorId: "approver_1",
      payloadHash: payloadHash({ amount: 999 }),
    }),
    (e: any) => e?.code === "APPROVAL_PAYLOAD_MISMATCH",
  );
});

test("approve/reject fails on cross-tenant scope", async () => {
  const { store } = makeStore();
  const req = await createApprovalRequest(store, {
    tenantId: "tenant_a",
    subjectType: "task",
    subjectId: "task_1",
    actionType: "payment.execute",
    payload: { amount: 100 },
    riskLevel: "high",
    requestedBy: "user_1",
    expiresAt: "2099-01-01T00:00:00.000Z",
  });

  await assert.rejects(
    () => approveApprovalRequest(store, {
      tenantId: "tenant_b",
      requestId: req.id,
      actorId: "approver_1",
      payloadHash: req.payloadHash,
    }),
    (e: any) => e?.code === "NOT_FOUND",
  );
});

test("approve fails when request is expired", async () => {
  const { store } = makeStore();
  const req = await createApprovalRequest(store, {
    tenantId: "tenant_a",
    subjectType: "task",
    subjectId: "task_1",
    actionType: "payment.execute",
    payload: { amount: 100 },
    riskLevel: "high",
    requestedBy: "user_1",
    createdAt: "2026-01-01T00:00:00.000Z",
    expiresAt: "2026-01-01T00:10:00.000Z",
  });

  assert.equal(isApprovalExpired(req, "2026-01-01T00:10:00.000Z"), true);
  await assert.rejects(
    () => approveApprovalRequest(store, {
      tenantId: "tenant_a",
      requestId: req.id,
      actorId: "approver_1",
      payloadHash: req.payloadHash,
      decidedAt: "2026-01-01T00:10:00.000Z",
    }),
    (e: any) => e?.code === "APPROVAL_EXPIRED",
  );
});

test("expireApprovalRequest marks pending expired request and records decision", async () => {
  const { store, decisions } = makeStore();
  const req = await createApprovalRequest(store, {
    tenantId: "tenant_a",
    subjectType: "task",
    subjectId: "task_1",
    actionType: "payment.execute",
    payload: { amount: 100 },
    riskLevel: "high",
    requestedBy: "user_1",
    createdAt: "2026-01-01T00:00:00.000Z",
    expiresAt: "2026-01-01T00:10:00.000Z",
  });

  const expired = await expireApprovalRequest(store, {
    tenantId: "tenant_a",
    requestId: req.id,
    at: "2026-01-01T00:11:00.000Z",
  });
  assert.equal(expired?.status, "expired");
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0]?.reason, "expired");

  const again = await expireApprovalRequest(store, {
    tenantId: "tenant_a",
    requestId: req.id,
    at: "2026-01-01T00:12:00.000Z",
  });
  assert.equal(again, null);
});

test("tenant scope validation helpers reject mismatches", () => {
  assert.throws(() => assertApprovalTenantScope("tenant_a", "tenant_b"), (e: any) => e?.code === "NOT_FOUND");
  assert.throws(() => assertApprovalPayloadBinding({ id: "apr1", payloadHash: "sha256:aaa" }, "sha256:bbb"), (e: any) => e?.code === "APPROVAL_PAYLOAD_MISMATCH");

  const req = buildApprovalRequest({
    tenantId: "tenant_a",
    subjectType: "task",
    subjectId: "task_1",
    actionType: "payment.execute",
    payload: { a: 1 },
    riskLevel: "high",
    requestedBy: "user_1",
  });
  assert.throws(() => assertApprovalRequestScope(req, { tenantId: "tenant_a", subjectId: "other" }), (e: any) => e?.code === "APPROVAL_SCOPE_MISMATCH");
  assert.throws(() => assertApprovalRequestScope(req, { tenantId: "tenant_a", actionType: "transfer.wire" }), (e: any) => e?.code === "APPROVAL_SCOPE_MISMATCH");
  assert.doesNotThrow(() => assertApprovalRequestScope(req, { tenantId: "tenant_a", subjectType: "task", subjectId: "task_1", actionType: "payment.execute", payloadHash: req.payloadHash }));
});

test("buildApprovalRequest validates input and expiration", () => {
  assert.throws(() => buildApprovalRequest({
    tenantId: "",
    subjectType: "task",
    subjectId: "t1",
    actionType: "x",
    payload: {},
    riskLevel: "high",
    requestedBy: "u1",
  }), (e: any) => e?.code === "TENANT_REQUIRED");

  assert.throws(() => buildApprovalRequest({
    tenantId: "tenant_a",
    subjectType: "task",
    subjectId: "t1",
    actionType: "x",
    payload: {},
    riskLevel: "high",
    requestedBy: "u1",
    createdAt: "2026-01-01T00:10:00.000Z",
    expiresAt: "2026-01-01T00:09:00.000Z",
  }), (e: any) => e?.code === "VALIDATION_ERROR");
});
