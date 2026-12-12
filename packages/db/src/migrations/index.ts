import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Migration } from "../types.ts";

const here = dirname(fileURLToPath(import.meta.url));

function readSql(relativePath: string): string {
  return readFileSync(join(here, relativePath), "utf8");
}

export function getSqliteMigrations(): Migration[] {
  return [
    { id: "001_init", name: "001_init.sql", sql: readSql("sqlite/001_init.sql") },
    { id: "002_idempotency", name: "002_idempotency.sql", sql: readSql("sqlite/002_idempotency.sql") },
    { id: "003_outbox_worker", name: "003_outbox_worker.sql", sql: readSql("sqlite/003_outbox_worker.sql") },
    { id: "004_worker_registry", name: "004_worker_registry.sql", sql: readSql("sqlite/004_worker_registry.sql") },
  ];
}

export function getPgMigrations(): Migration[] {
  return [
    { id: "001_init", name: "001_init.sql", sql: readSql("pg/001_init.sql") },
    { id: "002_idempotency", name: "002_idempotency.sql", sql: readSql("pg/002_idempotency.sql") },
    { id: "003_outbox_worker", name: "003_outbox_worker.sql", sql: readSql("pg/003_outbox_worker.sql") },
    { id: "004_worker_registry", name: "004_worker_registry.sql", sql: readSql("pg/004_worker_registry.sql") },
  ];
}
