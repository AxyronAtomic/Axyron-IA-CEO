/**
 * @axyron/security - Auth + tenant guard primitives (Fase 1a minimal).
 * No secrets are stored here; callers inject configured values.
 */

import { verifySessionToken } from "./session.ts";

export type AuthMode = "local-owner";

export interface AuthContext {
  tenantId: string;
  actorId: string;
  actorType: "human" | "agent" | "system" | "policy";
  authMode: AuthMode;
  subject: string; // email or service id
}

export interface IdentityProvider {
  readonly mode: AuthMode;
  authenticateBearer(token: string): Promise<AuthContext | null>;
}

export interface LocalOwnerIdentityConfig {
  token: string | undefined;
  tenantId: string;
  userId: string;
  email: string;
  /** When set, signed session tokens (see ./session.ts) are accepted too. */
  sessionSecret?: string | undefined;
}

/**
 * Minimal local-owner provider. Compares bearer token to configured LOCAL_OWNER_TOKEN.
 * Token must be injected from env/config; never hardcode secrets.
 */
export class LocalOwnerIdentityProvider implements IdentityProvider {
  public readonly mode: AuthMode = "local-owner";
  private readonly token: string | undefined;
  private readonly sessionSecret: string | undefined;
  private readonly ctx: AuthContext;

  constructor(config: LocalOwnerIdentityConfig) {
    this.token = config.token;
    this.sessionSecret = config.sessionSecret;
    this.ctx = {
      tenantId: config.tenantId,
      actorId: config.userId,
      actorType: "human",
      authMode: "local-owner",
      subject: config.email,
    };
  }

  async authenticateBearer(token: string): Promise<AuthContext | null> {
    if (!token) return null;
    // Static local-owner token (constant-time-ish compare).
    if (this.token && token.length === this.token.length) {
      let diff = 0;
      for (let i = 0; i < token.length; i++) {
        diff |= token.charCodeAt(i) ^ this.token.charCodeAt(i);
      }
      if (diff === 0) return { ...this.ctx };
    }
    // Signed session tokens, when a session secret is configured.
    if (this.sessionSecret) {
      return verifySessionToken({ secret: this.sessionSecret, token });
    }
    return null;
  }
}

export class AuthError extends Error {
  public readonly code: "UNAUTHORIZED" | "FORBIDDEN";
  public readonly status: number;
  constructor(code: "UNAUTHORIZED" | "FORBIDDEN", message: string) {
    super(message);
    this.name = "AuthError";
    this.code = code;
    this.status = code === "UNAUTHORIZED" ? 401 : 403;
  }
}

export function parseBearerAuthorization(header: string | undefined): string | null {
  if (!header) return null;
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!m) return null;
  const token = m[1]?.trim();
  return token ? token : null;
}

export function assertTenantAccess(ctx: AuthContext, requestedTenantId: string | undefined): string {
  if (!requestedTenantId || requestedTenantId.trim().length === 0) {
    throw new AuthError("FORBIDDEN", "x-tenant-id header is required");
  }
  if (requestedTenantId !== ctx.tenantId) {
    // deny cross-tenant explicitly (no existence leak is less relevant at guard level; 403 is clear)
    throw new AuthError("FORBIDDEN", "Cross-tenant access denied");
  }
  return requestedTenantId;
}

export * from "./policy.ts";
export * from "./approvals.ts";
export * from "./session.ts";
