export type DbProfile = "local-sqlite" | "local-pg";
export type AuthMode = "local-owner";

export interface AppConfig {
  appEnv: string;
  port: number;
  logLevel: "debug" | "info" | "warn" | "error";
  requestIdHeader: string;
  authMode: AuthMode;
  dbProfile: DbProfile;
  sqlitePath: string;
  databaseUrl: string | undefined;
  pg: {
    host: string;
    port: number;
    database: string;
    user: string;
    password: string | undefined;
  };
  artifactsDir: string;
  defaultMaxReplans: number;
  defaultTaskMaxAttempts: number;
  localOwner: {
    token: string | undefined;
    sessionSecret: string | undefined;
    tenantId: string;
    userId: string;
    email: string;
  };
}

function readEnv(name: string): string | undefined {
  const value = process.env[name];
  if (value === undefined || value === "") return undefined;
  return value;
}

function readInt(name: string, fallback: number): number {
  const raw = readEnv(name);
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) {
    throw new Error(`Invalid integer for ${name}: ${raw}`);
  }
  return n;
}

function readEnum<T extends string>(name: string, allowed: readonly T[], fallback: T): T {
  const raw = readEnv(name);
  if (raw === undefined) return fallback;
  if ((allowed as readonly string[]).includes(raw)) return raw as T;
  throw new Error(`Invalid value for ${name}: ${raw}. Allowed: ${allowed.join(", ")}`);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  // env is read from process.env by default; parameter allows tests without mutating globals.
  const prev = process.env;
  if (env !== process.env) {
    // shallow overlay for deterministic tests
    (process as unknown as { env: NodeJS.ProcessEnv }).env = { ...prev, ...env };
  }
  try {
    const dbProfile = readEnum("DB_PROFILE", ["local-sqlite", "local-pg"] as const, "local-sqlite");
    const authMode = readEnum("AUTH_MODE", ["local-owner"] as const, "local-owner");
    const logLevel = readEnum("LOG_LEVEL", ["debug", "info", "warn", "error"] as const, "info");
    return {
      appEnv: readEnv("APP_ENV") ?? "development",
      port: readInt("PORT", 3000),
      logLevel,
      requestIdHeader: (readEnv("REQUEST_ID_HEADER") ?? "x-request-id").toLowerCase(),
      authMode,
      dbProfile,
      sqlitePath: readEnv("SQLITE_PATH") ?? "./data/axyron.db",
      databaseUrl: readEnv("DATABASE_URL"),
      pg: {
        host: readEnv("PGHOST") ?? "127.0.0.1",
        port: readInt("PGPORT", 5432),
        database: readEnv("PGDATABASE") ?? "axyron",
        user: readEnv("PGUSER") ?? "axyron",
        password: readEnv("PGPASSWORD"),
      },
      artifactsDir: readEnv("ARTIFACTS_DIR") ?? "./data/artifacts",
      defaultMaxReplans: readInt("DEFAULT_MAX_REPLANS", 3),
      defaultTaskMaxAttempts: readInt("DEFAULT_TASK_MAX_ATTEMPTS", 3),
      localOwner: {
        token: readEnv("LOCAL_OWNER_TOKEN"),
        sessionSecret: readEnv("LOCAL_SESSION_SECRET"),
        tenantId: readEnv("LOCAL_OWNER_TENANT_ID") ?? "tenant_local_owner",
        userId: readEnv("LOCAL_OWNER_USER_ID") ?? "user_local_owner",
        email: readEnv("LOCAL_OWNER_EMAIL") ?? "owner@local.axyron",
      },
    };
  } finally {
    if (env !== prev) {
      (process as unknown as { env: NodeJS.ProcessEnv }).env = prev;
    }
  }
}

export function redactConfigForLog(config: AppConfig): Record<string, unknown> {
  return {
    appEnv: config.appEnv,
    port: config.port,
    logLevel: config.logLevel,
    authMode: config.authMode,
    dbProfile: config.dbProfile,
    sqlitePath: config.sqlitePath,
    pg: {
      host: config.pg.host,
      port: config.pg.port,
      database: config.pg.database,
      user: config.pg.user,
      passwordConfigured: Boolean(config.pg.password),
    },
    databaseUrlConfigured: Boolean(config.databaseUrl),
    artifactsDir: config.artifactsDir,
    localOwner: {
      tokenConfigured: Boolean(config.localOwner.token),
      sessionSecretConfigured: Boolean(config.localOwner.sessionSecret),
      tenantId: config.localOwner.tenantId,
      userId: config.localOwner.userId,
      email: config.localOwner.email,
    },
  };
}
