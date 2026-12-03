// Шина событий приложения. Модули сообщают о случившемся, не зная, кто на это реагирует:
// например, восстановление копии базы не импортирует кэш каталога кейсов.
//
// Каталог событий — тип AppEvents ниже (описание — docs/ARCHITECTURE.md).
// Подписки собираются в одном месте — application/event-handlers.ts, подключает их app.ts.
//
// emit ждёт всех подписчиков по очереди. Ошибка подписчика пишется в лог и не прерывает
// ни остальных подписчиков, ни код, который отправил событие.

export interface AppEvents {
  /** Миграции и справочники применены (старт сервера, npm run db:migrate). */
  'database:migrated': Record<string, never>;
  /** База восстановлена из резервной копии; все сессии закрыты. */
  'backup:restored': { createdAt: string; restoredBy: string | null; rows: number };
  /** Игрок заблокирован администратором. */
  'user:banned': { userId: number; adminId: number; until: string | null };
  /** Игрок разблокирован администратором. */
  'user:unbanned': { userId: number; adminId: number };
  /** Администратор изменил баланс игрока. */
  'balance:adjusted': { userId: number; adminId: number; amount: number; balance: number };
}

type Listener<T> = (payload: T) => void | Promise<void>;

export class EventBus<Events extends object> {
  readonly #listeners = new Map<keyof Events, Set<Listener<never>>>();

  /** Подписка. Возвращает функцию отписки. */
  on<K extends keyof Events>(event: K, listener: Listener<Events[K]>): () => void {
    let set = this.#listeners.get(event);
    if (!set) this.#listeners.set(event, (set = new Set()));
    set.add(listener as Listener<never>);
    return () => this.off(event, listener);
  }

  off<K extends keyof Events>(event: K, listener: Listener<Events[K]>): void {
    this.#listeners.get(event)?.delete(listener as Listener<never>);
  }

  async emit<K extends keyof Events>(event: K, payload: Events[K]): Promise<void> {
    for (const listener of [...(this.#listeners.get(event) ?? [])]) {
      try {
        await (listener as Listener<Events[K]>)(payload);
      } catch (error) {
        console.error(`Событие ${String(event)}: ошибка подписчика`, error instanceof Error ? error.message : error);
      }
    }
  }

  listenerCount(event: keyof Events): number {
    return this.#listeners.get(event)?.size ?? 0;
  }

  clear(): void {
    this.#listeners.clear();
  }
}

/** Общая шина процесса. */
export const events = new EventBus<AppEvents>();
