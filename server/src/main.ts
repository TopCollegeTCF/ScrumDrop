import { createApp } from './app.ts';
import { startRocketClock } from './application/casino/rocket-room.ts';
import { config } from './core/config.ts';
import { pool } from './infrastructure/db.ts';
import { runMigrations } from './infrastructure/migrate.ts';
import { applyAdminUsersSetting, applySecretAdminSetting, watchAdminsFile } from './application/admin/provisioning.ts';
import { startPokerRoomsClock } from './application/poker/rooms-service.ts';
import { closeRedis } from './infrastructure/redis.ts';
import { registerEventHandlers } from './application/event-handlers.ts';
import { events } from './core/event-bus.ts';

function explainDbError(error: unknown) {
  const code = (error as { code?: string } | null)?.code;
  if (code === 'ECONNREFUSED' || code === 'ENOTFOUND' || code === '28P01' || code === '3D000') {
    console.error(
      `\nНе удалось подключиться к PostgreSQL (${code}).\n` +
        `Проверьте DATABASE_URL и что база запущена:\n` +
        `  docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d postgres redis — из корня проекта\n` +
        `  npm run db:local          — локальный PostgreSQL без Docker (в отдельном терминале)\n`,
    );
  }
}

/** Ошибки «база ещё не готова»: в Docker сервер часто стартует раньше PostgreSQL. */
const NOT_READY = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'ECONNRESET', '57P03']);

/** Подключение к базе с ожиданием до DB_WAIT_SECONDS, затем миграции. */
async function prepareDatabase() {
  const deadline = Date.now() + config.dbWaitSeconds * 1000;
  for (;;) {
    try {
      if (config.migrateOnStart) await runMigrations(pool, (message) => console.log(message));
      else await pool.query('SELECT 1');
      return;
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      if (!code || !NOT_READY.has(code) || Date.now() >= deadline) throw error;
      console.log(`PostgreSQL ещё недоступен (${code}) — жду 2 секунды…`);
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
}

try {
  await prepareDatabase();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  explainDbError(error);
  await pool.end();
  process.exit(1);
}

// Сиды могли измениться — подписчики (кэш каталога кейсов) обновятся.
registerEventHandlers();
await events.emit('database:migrated', {});

// Администраторы без консоли: секреты ADMIN_USERNAME/ADMIN_EMAIL/ADMIN_PASSWORD (создать аккаунт),
// ADMIN_USERS (выдать права при старте) и файл ADMINS_FILE (следим за ним).
// Итог — в лог, чтобы было видно, что настройка дошла.
await applySecretAdminSetting();
await applyAdminUsersSetting();
const stopAdminsWatch = watchAdminsFile();

const server = createApp().listen(config.port, config.host, () => {
  console.log(`ScrumDrop запущен: http://localhost:${config.port}`);
  if (config.demoTopUp) console.log('Демо-пополнение монет включено (DEMO_TOP_UP=true).');
});
const stopRocketClock = startRocketClock();
const stopPokerRoomsClock = startPokerRoomsClock();

let stopping = false;
function shutdown() {
  if (stopping) return;
  stopping = true;
  stopRocketClock();
  stopPokerRoomsClock();
  stopAdminsWatch();
  console.log('Останавливаю сервер…');
  server.close(async () => {
    await closeRedis();
    await pool.end().finally(() => process.exit(0));
  });
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
