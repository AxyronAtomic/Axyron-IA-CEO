import type { DbClient, Migration, MigrationRunnerResult, QueryResult, TransactionalDb, TxClient } from "../types.ts";

export interface PgDbOptions {
  connectionString?: string;
  host?: string;
  port?: number;
  database?: string;
  user?: string;
  password?: string | undefined;
}

// Minimal interface to avoid hard type dependency at build time when pg types vary.
interface PgPoolLike {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[]; rowCount: number | null }>;
  connect(): Promise<PgClientLike>;
  end(): Promise<void>;
}
interface PgClientLike {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[]; rowCount: number | null }>;
  release(): void;
}

async function loadPg(): Promise<{ Pool: new (config: Record<string, unknown>) => PgPoolLike }> {
  // dynamic import so sqlite-only environments don't need pg installed at runtime
  const mod = await import("pg") as unknown as { default?: { Pool: new (config: Record<string, unknown>) => PgPoolLike }; Pool?: new (config: Record<string, unknown>) => PgPoolLike };
  const Pool = mod.Pool ?? mod.default?.Pool;
  if (!Pool) throw new Error("pg module did not export Pool");
  return { Pool };
}

export class PgDb implements TransactionalDb {
  public readonly kind = "pg" as const;
  private readonly pool: PgPoolLike;

  private constructor(pool: PgPoolLike) {
    this.pool = pool;
  }

  static async create(options: PgDbOptions): Promise<PgDb> {
    const { Pool } = await loadPg();
    const config: Record<string, unknown> = {};
    if (options.connectionString) config["connectionString"] = options.connectionString;
    if (options.host) config["host"] = options.host;
    if (options.port !== undefined) config["port"] = options.port;
    if (options.database) config["database"] = options.database;
    if (options.user) config["user"] = options.user;
    if (options.password !== undefined) config["password"] = options.password;
    const pool = new Pool(config);
    return new PgDb(pool);
  }

  async query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>> {
    const res = await this.pool.query(sql, params ?? []);
    return { rows: (res.rows as T[]) ?? [], rowCount: res.rowCount ?? (res.rows?.length ?? 0) };
  }

  async exec(sql: string): Promise<void> {
    await this.pool.query(sql);
  }

  async transaction<T>(fn: (tx: TxClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const tx: TxClient = {
        kind: this.kind,
        query: async <R = Record<string, unknown>>(sql: string, params?: unknown[]) => {
          const res = await client.query(sql, params ?? []);
          return { rows: (res.rows as R[]) ?? [], rowCount: res.rowCount ?? (res.rows?.length ?? 0) };
        },
        exec: async (sql: string) => { await client.query(sql); },
      };
      const result = await fn(tx);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      try { await client.query("ROLLBACK"); } catch { /* ignore */ }
      throw err;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

function ensureMigrationsTableSql(): string {
  return `CREATE TABLE IF NOT EXISTS schema_migrations (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TIMESTAMPTZ NOT NULL
  );`;
}

export async function runPgMigrations(db: PgDb, migrations: Migration[]): Promise<MigrationRunnerResult> {
  await db.exec(ensureMigrationsTableSql());
  const appliedRows = await db.query<{ id: string }>("SELECT id FROM schema_migrations ORDER BY id");
  const appliedSet = new Set(appliedRows.rows.map((r) => r.id));
  const result: MigrationRunnerResult = { applied: [], alreadyApplied: [] };

  for (const m of migrations) {
    if (appliedSet.has(m.id)) {
      result.alreadyApplied.push(m.id);
      continue;
    }
    await db.transaction(async (tx) => {
      await tx.exec(m.sql);
      await tx.query(
        "INSERT INTO schema_migrations (id, name, applied_at) VALUES ($1, $2, $3)",
        [m.id, m.name, new Date().toISOString()],
      );
    });
    result.applied.push(m.id);
  }
  return result;
}
