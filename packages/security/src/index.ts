/**
 * @axyron/security - Auth + tenant guard primitives (Fase 1a minimal).
 * No secrets are stored here; callers inject configured values.
 */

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
}

/**
 * Minimal local-owner provider. Compares bearer token to configured LOCAL_OWNER_TOKEN.
 * Token must be injected from env/config; never hardcode secrets.
 */
export class LocalOwnerIdentityProvider implements IdentityProvider {
  public readonly mode: AuthMode = "local-owner";
  private readonly token: string | undefined;
  private readonly ctx: AuthContext;

  constructor(config: LocalOwnerIdentityConfig) {
    this.token = config.token;
    this.ctx = {
      tenantId: config.tenantId,
      actorId: config.userId,
      actorType: "human",
      authMode: "local-owner",
      subject: config.email,
    };
  }

  async authenticateBearer(token: string): Promise<AuthContext | null> {
    if (!this.token) return null; // auth not configured => deny
    if (!token || token.length !== this.token.length) {
      // constant-time-ish compare for same-length; length check avoids throwing on timingSafeEqual
      // but we still avoid leaking config. Use manual constant compare.
      if (!this.token) return null;
      // fallthrough to safe compare path below only when lengths match
    }
    if (token.length !== this.token.length) return null;
    let diff = 0;
    for (let i = 0; i < token.length; i++) {
      diff |= token.charCodeAt(i) ^ this.token.charCodeAt(i);
    }
    if (diff !== 0) return null;
    return { ...this.ctx };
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
