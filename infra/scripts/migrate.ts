import { loadConfig, redactConfigForLog } from "../../packages/config/src/index.ts";
import { createLogger } from "../../packages/observability/src/index.ts";
import { migrateDb, openDb } from "../../packages/db/src/index.ts";

async function main(): Promise<void> {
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
