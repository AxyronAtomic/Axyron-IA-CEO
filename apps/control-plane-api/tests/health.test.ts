import test from "node:test";
import assert from "node:assert/strict";

import { startServer } from "../src/main.ts";

test("GET /health returns ok JSON with request ids", async (t) => {
  const server = await startServer({
    port: 0,
    host: "127.0.0.1",
    config: {
      appEnv: "test",
      port: 0,
      logLevel: "error",
      requestIdHeader: "x-request-id",
      authMode: "local-owner",
      dbProfile: "local-sqlite",
      sqlitePath: ":memory:",
      databaseUrl: undefined,
      pg: { host: "127.0.0.1", port: 5432, database: "axyron", user: "axyron", password: undefined },
      artifactsDir: "./data/artifacts",
      defaultMaxReplans: 3,
      defaultTaskMaxAttempts: 3,
    },
  });

  t.after(async () => {
    await server.close();
  });

  const res = await fetch(`${server.url}/health`, {
    headers: {
      "x-request-id": "req_test_123",
      "x-correlation-id": "corr_test_123",
    },
  });

  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-request-id"), "req_test_123");
  assert.equal(res.headers.get("x-correlation-id"), "corr_test_123");

  const body = await res.json() as Record<string, unknown>;
  assert.equal(body.ok, true);
  assert.equal(body.service, "control-plane-api");
  assert.equal(body.dbProfile, "local-sqlite");
  assert.equal(typeof body.ts, "string");
});

test("unknown route returns JSON 404", async (t) => {
  const server = await startServer({
    port: 0,
    host: "127.0.0.1",
    config: {
      appEnv: "test",
      port: 0,
      logLevel: "error",
      requestIdHeader: "x-request-id",
      authMode: "local-owner",
      dbProfile: "local-sqlite",
      sqlitePath: ":memory:",
      databaseUrl: undefined,
      pg: { host: "127.0.0.1", port: 5432, database: "axyron", user: "axyron", password: undefined },
      artifactsDir: "./data/artifacts",
      defaultMaxReplans: 3,
      defaultTaskMaxAttempts: 3,
    },
  });

  t.after(async () => {
    await server.close();
  });

  const res = await fetch(`${server.url}/nope`);
  assert.equal(res.status, 404);
  const body = await res.json() as { ok: boolean; error: { code: string } };
  assert.equal(body.ok, false);
  assert.equal(body.error.code, "NOT_FOUND");
  assert.equal(typeof res.headers.get("x-request-id"), "string");
  assert.equal(typeof res.headers.get("x-correlation-id"), "string");
});
