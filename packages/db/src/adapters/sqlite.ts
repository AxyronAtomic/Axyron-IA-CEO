import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { DbClient, Migration, MigrationRunnerResult, QueryResult, TransactionalDb, TxClient } from "../types.ts";

export interface SqliteDbOptions {
  path: string;
}

function normalizeParams(params?: unknown[]): unknown[] {
  if (!params) return [];
  // node:sqlite binds undefined poorly; convert undefined to null.
  return params.map((p) => (p === undefined ? null : p));
}

export class SqliteDb implements TransactionalDb {
  public readonly kind = "sqlite" as const;
  private readonly db: DatabaseSync;

  constructor(options: SqliteDbOptions) {
    if (options.path !== ":memory:") {
      mkdirSync(dirname(options.path), { recursive: true });
    }
    this.db = new DatabaseSync(options.path);
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
  }

  async query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>> {
    const stmt = this.db.prepare(sql);
    const bind = normalizeParams(params);
    // node:sqlite: .all() returns rows for SELECT; for statements without returning rows use .run()
    const trimmed = sql.trim().toLowerCase();
    const isRead = trimmed.startsWith("select") || trimmed.startsWith("with") || trimmed.includes(" returning");
    if (isRead) {
      const rows = stmt.all(...(bind as any[])) as unknown as T[];
      return { rows, rowCount: rows.length };
    }
    const info = stmt.run(...(bind as any[]));
    return { rows: [] as T[], rowCount: Number(info.changes ?? 0) };
  }

  async exec(sql: string): Promise<void> {
    this.db.exec(sql);
  }

  async transaction<T>(fn: (tx: TxClient) => Promise<T>): Promise<T> {
    this.db.exec("BEGIN IMMEDIATE");
    const tx: TxClient = {
      kind: this.kind,
      query: <R = Record<string, unknown>>(sql: string, params?: unknown[]) => this.query<R>(sql, params),
      exec: (sql: string) => this.exec(sql),
    };
    try {
      const result = await fn(tx);
      this.db.exec("COMMIT");
      return result;
    } catch (err) {
      try { this.db.exec("ROLLBACK"); } catch { /* ignore rollback error */ }
      throw err;
    }
  }

  async close(): Promise<void> {
    this.db.close();
  }

  // Sync helpers useful for tests/migrations
  execSync(sql: string): void {
    this.db.exec(sql);
  }
}

export async function createSqliteDb(options: SqliteDbOptions): Promise<SqliteDb> {
  return new SqliteDb(options);
}

function ensureMigrationsTableSql(): string {
  return `CREATE TABLE IF NOT EXISTS schema_migrations (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL
  );`;
}

export async function runSqliteMigrations(db: SqliteDb, migrations: Migration[]): Promise<MigrationRunnerResult> {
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
        "INSERT INTO schema_migrations (id, name, applied_at) VALUES (?, ?, ?)",
        [m.id, m.name, new Date().toISOString()],
      );
    });
    result.applied.push(m.id);
  }
  return result;
}
