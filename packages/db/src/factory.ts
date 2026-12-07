import type { AppConfig } from "@axyron/config";
import { createSqliteDb, runSqliteMigrations, type SqliteDb } from "./adapters/sqlite.ts";
import { PgDb, runPgMigrations } from "./adapters/pg.ts";
import { getPgMigrations, getSqliteMigrations } from "./migrations/index.ts";
import type { MigrationRunnerResult, TransactionalDb } from "./types.ts";

export type AnyDb = TransactionalDb;

export async function openDb(config: AppConfig): Promise<AnyDb> {
  if (config.dbProfile === "local-sqlite") {
    return createSqliteDb({ path: config.sqlitePath });
  }
  if (config.databaseUrl) {
    return PgDb.create({ connectionString: config.databaseUrl });
  }
  return PgDb.create({
    host: config.pg.host,
    port: config.pg.port,
    database: config.pg.database,
    user: config.pg.user,
    password: config.pg.password,
  });
}

export async function migrateDb(db: AnyDb): Promise<MigrationRunnerResult> {
  if (db.kind === "sqlite") {
    return runSqliteMigrations(db as SqliteDb, getSqliteMigrations());
  }
  return runPgMigrations(db as PgDb, getPgMigrations());
}
