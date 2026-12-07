import { cpSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..");
const srcRoot = join(repoRoot, "packages", "db", "src", "migrations");
const distRoot = join(repoRoot, "packages", "db", "dist", "migrations");

const dialects = ["sqlite", "pg"];
for (const dialect of dialects) {
  const from = join(srcRoot, dialect);
  const to = join(distRoot, dialect);
  if (!existsSync(from)) {
    console.error(`[copy-migrations] missing source dir: ${from}`);
    process.exit(1);
  }
  mkdirSync(to, { recursive: true });
  cpSync(from, to, { recursive: true });
  console.log(`[copy-migrations] copied ${from} -> ${to}`);
}
