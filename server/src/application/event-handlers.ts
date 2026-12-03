// Реакции приложения на события шины (core/event-bus.ts). Подключаются один раз — из app.ts.
import { events as defaultBus, type AppEvents, type EventBus } from '../core/event-bus.ts';
import { invalidateCasesCache } from './cases/cases-service.ts';

const wired = new WeakSet<object>();

export function registerEventHandlers(bus: EventBus<AppEvents> = defaultBus): void {
  if (wired.has(bus)) return;
  wired.add(bus);

  // Каталог кейсов кэшируется в Redis — после смены данных в базе кэш сбрасываем.
  bus.on('database:migrated', () => invalidateCasesCache());
  bus.on('backup:restored', () => invalidateCasesCache());

  bus.on('backup:restored', ({ restoredBy, createdAt, rows }) => {
    console.log(
      `Резервная копия: база восстановлена администратором ${restoredBy ?? '?'} из копии от ${createdAt} ` +
        `(${rows} строк). Все сессии закрыты.`,
    );
  });

  // Действия администраторов — в лог сервера (подробности и причины — в таблице admin_actions).
  bus.on('user:banned', ({ userId, adminId, until }) => {
    console.log(`Админ-панель: администратор #${adminId} заблокировал игрока #${userId} ${until ? `до ${until}` : 'навсегда'}.`);
  });
  bus.on('user:unbanned', ({ userId, adminId }) => {
    console.log(`Админ-панель: администратор #${adminId} снял бан с игрока #${userId}.`);
  });
  bus.on('balance:adjusted', ({ userId, adminId, amount, balance }) => {
    console.log(`Админ-панель: администратор #${adminId} изменил баланс игрока #${userId} на ${amount} (стало ${balance}).`);
  });
}
