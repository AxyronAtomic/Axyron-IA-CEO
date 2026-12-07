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
  ];
}

export function getPgMigrations(): Migration[] {
  return [
    { id: "001_init", name: "001_init.sql", sql: readSql("pg/001_init.sql") },
    { id: "002_idempotency", name: "002_idempotency.sql", sql: readSql("pg/002_idempotency.sql") },
  ];
}
