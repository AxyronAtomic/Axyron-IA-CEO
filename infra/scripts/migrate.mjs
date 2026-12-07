import { loadConfig, redactConfigForLog } from "../../packages/config/dist/index.js";
import { createLogger } from "../../packages/observability/dist/index.js";
import { migrateDb, openDb } from "../../packages/db/dist/index.js";

async function main() {
  const config = loadConfig(process.env);
  const logger = createLogger({ level: config.logLevel, service: "migrate" });
  logger.info("migration_start", { config: redactConfigForLog(config) });
  const db = await openDb(config);
  try {
    const result = await migrateDb(db);
    logger.info("migration_complete", { applied: result.applied, alreadyApplied: result.alreadyApplied });
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
