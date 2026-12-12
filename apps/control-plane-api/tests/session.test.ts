/**
 * Sessions (C02, S-03): the owner token is exchanged for a signed, expiring
 * session token that authenticates subsequent requests.
 */
import test from "node:test";
import assert from "node:assert/strict";

import { startServer, type StartedApiServer } from "../src/main.ts";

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

async function boot(t: test.TestContext): Promise<StartedApiServer> {
  const server = await startServer({ port: 0, host: "127.0.0.1", config: makeConfig() });
  t.after(async () => {
    await server.close();
  });
  return server;
}

async function postJson(url: string, body: unknown, headers: Record<string, string> = { "content-type": "application/json" }) {
  const res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
  const json = (await res.json()) as any;
  return { res, json };
}

async function getJson(url: string, token: string) {
  const res = await fetch(url, {
    headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "x-tenant-id": TENANT },
  });
  const json = (await res.json()) as any;
  return { res, json };
}

test("owner token is exchanged for a signed session that authenticates requests", async (t) => {
  const server = await boot(t);

  const login = await postJson(`${server.url}/v1/auth/login`, { token: OWNER_TOKEN });
  assert.equal(login.res.status, 200);
  const sessionToken = login.json.data.session_token as string;
  assert.match(sessionToken, /^axs1\./);
  assert.equal(login.json.data.role, "owner");

  const goals = await getJson(`${server.url}/v1/goals`, sessionToken);
  assert.equal(goals.res.status, 200);

  const me = await getJson(`${server.url}/v1/auth/me`, sessionToken);
  assert.equal(me.res.status, 200);
  assert.equal(me.json.data.role, "owner");
  assert.equal(me.json.data.identity.tenant_id, TENANT);
});

test("invalid, tampered and expired sessions are rejected", async (t) => {
  const server = await boot(t);

  const wrong = await postJson(`${server.url}/v1/auth/login`, { token: "not-the-owner-token" });
  assert.equal(wrong.res.status, 401);

  const login = await postJson(`${server.url}/v1/auth/login`, { token: OWNER_TOKEN });
  const token = login.json.data.session_token as string;
  const tampered = `${token.slice(0, -2)}xx`;
  assert.equal((await getJson(`${server.url}/v1/goals`, tampered)).res.status, 401);

  const shortLived = await postJson(`${server.url}/v1/auth/login`, { token: OWNER_TOKEN, expires_in_ms: 30 });
  assert.equal(shortLived.res.status, 200);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal((await getJson(`${server.url}/v1/goals`, shortLived.json.data.session_token)).res.status, 401);
});
