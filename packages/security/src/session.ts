/**
 * Signed session tokens (C02, S-03).
 *
 * Format: `axs1.<base64url(claims)>.<base64url(hmac-sha256)>`.
 * Secrets are injected by the caller; nothing is stored here.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { AuthContext } from "./index.ts";

export interface SessionClaims {
  tenant_id: string;
  actor_id: string;
  actor_type: AuthContext["actorType"];
  subject: string;
  issued_at: number;
  expires_at: number;
}

export const SESSION_TOKEN_PREFIX = "axs1";

function sign(secret: string, payload: string): Buffer {
  return createHmac("sha256", secret).update(payload).digest();
}

export function issueSessionToken(input: {
  secret: string;
  tenantId: string;
  actorId: string;
  actorType: AuthContext["actorType"];
  subject: string;
  ttlMs: number;
  now?: number;
}): { token: string; expires_at: string } {
  if (!input.secret) throw new Error("session secret is required");
  if (!Number.isInteger(input.ttlMs) || input.ttlMs <= 0) throw new Error("ttlMs must be a positive integer");
  const issued = input.now ?? Date.now();
  const claims: SessionClaims = {
    tenant_id: input.tenantId,
    actor_id: input.actorId,
    actor_type: input.actorType,
    subject: input.subject,
    issued_at: issued,
    expires_at: issued + input.ttlMs,
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signature = sign(input.secret, payload).toString("base64url");
  return { token: `${SESSION_TOKEN_PREFIX}.${payload}.${signature}`, expires_at: new Date(claims.expires_at).toISOString() };
}

export function verifySessionToken(input: { secret: string; token: string; now?: number }): AuthContext | null {
  if (!input.secret) return null;
  const parts = input.token.split(".");
  if (parts.length !== 3 || parts[0] !== SESSION_TOKEN_PREFIX) return null;
  const payload = parts[1]!;
  const signature = parts[2]!;

  const expected = sign(input.secret, payload);
  let given: Buffer;
  try {
    given = Buffer.from(signature, "base64url");
  } catch {
    return null;
  }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;

  let claims: SessionClaims;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as SessionClaims;
  } catch {
    return null;
  }
  const now = input.now ?? Date.now();
  if (typeof claims.expires_at !== "number" || claims.expires_at <= now) return null;
  if (typeof claims.tenant_id !== "string" || typeof claims.actor_id !== "string" || typeof claims.subject !== "string") return null;
  if (!["human", "agent", "system", "policy"].includes(claims.actor_type)) return null;

  return {
    tenantId: claims.tenant_id,
    actorId: claims.actor_id,
    actorType: claims.actor_type,
    authMode: "local-owner",
    subject: claims.subject,
  };
}
