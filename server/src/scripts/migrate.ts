// npm run db:migrate — применить миграции и справочники к DATABASE_URL.
import { pool } from '../infrastructure/db.ts';
import { runMigrations } from '../infrastructure/migrate.ts';
import { closeRedis } from '../infrastructure/redis.ts';
import { registerEventHandlers } from '../application/event-handlers.ts';
import { events } from '../core/event-bus.ts';

registerEventHandlers();

try {
  await runMigrations(pool, (message) => console.log(message));
  await events.emit('database:migrated', {});
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await closeRedis();
  await pool.end();
}
