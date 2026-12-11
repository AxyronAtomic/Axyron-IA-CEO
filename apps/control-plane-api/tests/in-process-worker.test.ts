/**
 * In-process OODA worker (C02): `startServer({ worker })` runs the outbox
 * worker inside the API process and stops it on close. The approval expiry
 * sweep is the observable side effect (deterministic given an expired row).
 */
import test from "node:test";
import assert from "node:assert/strict";

import { createTenant, getApprovalRequestById, insertApprovalRequest } from "@axyron/db";
import { startServer } from "../src/main.ts";

const OWNER_TOKEN = "example-owner-token";
const TENANT = "tenant_local_owner";

function makeConfig() {
  return {
    appEnv: "test",
    port: 0,
    logLevel: "error" as const,
    requestIdHeader: "x-request-id",
    authMode: "local-owner" as const,
    dbProfile: "local-sqlite" as const,
    sqlitePath: ":memory:",
    databaseUrl: undefined,
    pg: { host: "127.0.0.1", port: 5432, database: "axyron", user: "axyron", password: undefined },
    artifactsDir: "./data/artifacts",
    defaultMaxReplans: 3,
    defaultTaskMaxAttempts: 3,
    localOwner: {
      token: OWNER_TOKEN,
      sessionSecret: "example-session-secret",
      tenantId: TENANT,
      userId: "user_local_owner",
      email: "owner@local.axyron",
    },
  };
}

test("startServer runs the outbox worker in-process and stops it on close", async (t) => {
  const server = await startServer({
    port: 0,
    host: "127.0.0.1",
    config: makeConfig(),
    worker: { pollIntervalMs: 5, sweepIntervalMs: 5, workerId: "inproc_test" },
  });
  t.after(async () => {
    await server.close();
  });
  assert.ok(server.worker, "worker handle must be exposed");

  await createTenant(server.db, { id: TENANT, name: "In-process worker tenant" });
  const approvalId = "approval_inproc_1";
  await insertApprovalRequest(server.db, {
    id: approvalId,
    tenantId: TENANT,
    subjectType: "goal",
    subjectId: "goal_inproc",
    actionType: "payment.execute",
    payloadHash: "sha256:inproc",
    payload: { id: approvalId },
    riskLevel: "high",
    requestedBy: "user_local_owner",
    expiresAt: "2000-01-01T00:00:00.000Z",
  });

  const deadline = Date.now() + 3000;
  let status: string | undefined;
  while (Date.now() < deadline) {
    status = (await getApprovalRequestById(server.db, TENANT, approvalId))?.status;
    if (status === "expired") break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(status, "expired", "in-process sweep must expire the overdue approval");
});
