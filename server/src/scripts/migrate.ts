// npm run db:migrate — применить миграции и справочники к DATABASE_URL.
import { pool } from '../storage/db.ts';
import { runMigrations } from '../storage/migrate.ts';
import { closeRedis } from '../storage/redis.ts';
import { invalidateCasesCache } from '../routes/cases.ts';

try {
  await runMigrations(pool, (message) => console.log(message));
  await invalidateCasesCache();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await closeRedis();
  await pool.end();
}
