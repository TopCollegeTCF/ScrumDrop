// Шина событий фронтенда: разделы узнают о переменах, не импортируя друг друга.
//
// Каталог событий (подробнее — docs/ARCHITECTURE.md):
//   account:changed  — изменились данные игрока (state.user, инвентарь, история) → перерисовать
//   user:changed     — то же, с текущим игроком (или null после выхода) в качестве данных
//   session:expired  — сервер ответил 401: сессия закончилась
//   session:ended    — игрок вышел или сессия закончилась, состояние уже очищено
//   catalog:loaded   — каталог кейсов загружен (state.cases)
//   route:changed    — показан другой раздел: { hash, activity }
//   games:switched   — на странице мини-игр выбрана другая игра
//
// Ошибка подписчика пишется в консоль и не мешает остальным.

export class EventBus {
  #listeners = new Map();

  /** Подписка; возвращает функцию отписки. */
  on(event, listener) {
    let set = this.#listeners.get(event);
    if (!set) this.#listeners.set(event, (set = new Set()));
    set.add(listener);
    return () => this.off(event, listener);
  }

  off(event, listener) {
    this.#listeners.get(event)?.delete(listener);
  }

  emit(event, payload) {
    for (const listener of [...(this.#listeners.get(event) ?? [])]) {
      try {
        listener(payload);
      } catch (error) {
        console.error(`Событие ${event}: ошибка подписчика`, error);
      }
    }
  }
}

export const events = new EventBus();
