/**
 * API v1 smoke test on PostgreSQL (C02).
 *
 * Runs the real HTTP server against the real PG adapter when
 * `AXYRON_TEST_PG_URL` is set (CI provides a postgres:16 service); otherwise it
 * skips cleanly. The schema is reset before boot so runs are idempotent.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { PgDb } from "@axyron/db";
import { startServer } from "../src/main.ts";

const PG_URL = process.env["AXYRON_TEST_PG_URL"];
const OWNER_TOKEN = "example-owner-token";
const TENANT = "tenant_local_owner";

function makeConfig(url: string) {
  return {
    appEnv: "test",
    port: 0,
    logLevel: "error" as const,
    requestIdHeader: "x-request-id",
    authMode: "local-owner" as const,
    dbProfile: "local-pg" as const,
    sqlitePath: ":memory:",
    databaseUrl: url,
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

test("api v1 smoke on postgres: goal -> plan -> task -> evidence -> evaluate -> audit", { skip: PG_URL ? false : "AXYRON_TEST_PG_URL not set" }, async (t) => {
  const url = PG_URL;
  assert.ok(url, "AXYRON_TEST_PG_URL must be set to run the PostgreSQL API test");

  // Fresh schema so the server migrations and seed run deterministically.
  const admin = await PgDb.create({ connectionString: url });
  await admin.exec("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await admin.close();

  const server = await startServer({ port: 0, host: "127.0.0.1", config: makeConfig(url) });
  t.after(async () => {
    await server.close();
  });

  const headers = {
    "content-type": "application/json",
    authorization: `Bearer ${OWNER_TOKEN}`,
    "x-tenant-id": TENANT,
  };
  const post = async (path: string, body: unknown) => {
    const res = await fetch(`${server.url}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
    return { res, json: (await res.json()) as any };
  };

  const health = await fetch(`${server.url}/health`);
  assert.equal(health.status, 200);

  const goalRes = await post("/v1/goals", {
    title: "PG goal",
    objective: "validate api on postgres",
    success_criteria: [{ id: "c1", type: "manual_attestation", description: "x", required: true }],
  });
  assert.equal(goalRes.res.status, 201);
  const goalId = goalRes.json.data.goal.id as string;

  const planRes = await post(`/v1/goals/${goalId}/plans`, {
    rationale: "pg plan",
    tasks: [{ title: "pg task", type: "analysis" }],
  });
  assert.equal(planRes.res.status, 201);
  const taskId = planRes.json.data.tasks[0].id as string;

  const evidenceRes = await post(`/v1/tasks/${taskId}/evidence`, {
    kind: "manual_attestation",
    uri_ref: "artifact://pg/evidence/1",
    content_hash: "sha256:pg1",
  });
  assert.equal(evidenceRes.res.status, 201);

  const evalRes = await post(`/v1/tasks/${taskId}/evaluate`, {
    decision: "pass",
    criteria_type: "manual_attestation",
  });
  assert.equal(evalRes.res.status, 200);

  const auditRes = await fetch(`${server.url}/v1/audit?tenant=${encodeURIComponent(TENANT)}`, { headers });
  assert.equal(auditRes.status, 200);
  const auditJson = (await auditRes.json()) as any;
  assert.ok(Array.isArray(auditJson.data));
  assert.ok(auditJson.data.length >= 3, "expected audit events for goal/plan/task/evidence/evaluate");
});
