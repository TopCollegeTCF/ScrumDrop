// Сессия игрока: вход, обновление данных аккаунта, выход. Разделы узнают о переменах
// через события account:changed / user:changed (core/events.js).
import { api } from './api.js';
import { events } from './events.js';
import { showNotice } from './notice.js';
import { section } from './sections.js';
import { state } from './store.js';

let afterAuth = null; // куда вернуться после входа: { hash, caseCode }

/** Запомнить, куда вернуть игрока после входа (null — забыть). */
export function rememberReturn(target) {
  afterAuth = target;
}

/** Забрать место возврата после входа (один раз). */
export function takeReturn() {
  const target = afterAuth;
  afterAuth = null;
  return target;
}

/** Данные игрока изменились — перерисовать всё, что от них зависит. */
export function notifyAccountChanged() {
  events.emit('account:changed', state);
  events.emit('user:changed', state.user);
}

export async function loadSession() {
  try {
    state.user = (await api('/auth/session')).user;
  } catch (error) {
    state.user = null;
    showNotice(error.message);
  }
}

/** Перечитать аккаунт, инвентарь и историю; true — данные обновлены для того же игрока. */
export async function refreshAccount() {
  if (!state.user) return;
  const userId = state.user.id;
  try {
    const [session, inventory, history] = await Promise.all([api('/auth/session'), api('/inventory'), api('/history?limit=50')]);
    if (state.user?.id !== userId || session.user?.id !== userId) return;
    state.user = session.user;
    state.inventory = inventory.items;
    state.history = history.openings;
  } catch (error) {
    if (error.status !== 401) showNotice(error.message);
    return false;
  }
  notifyAccountChanged();
  section('skins')?.refreshInventory();
  return true;
}

export function signedOut(message) {
  state.user = null;
  state.inventory = [];
  state.history = [];
  notifyAccountChanged();
  if (message) showNotice(message);
  events.emit('session:ended');
}

/** Баланс пришёл из другого раздела (например, после бай-ина в покере). */
export function setBalance(balance) {
  if (!state.user || state.user.balance === balance) return;
  state.user.balance = balance;
  notifyAccountChanged();
}

/** Отправить гостя на вход; после входа вернуть в hash и (если указан) открыть кейс caseCode. */
export function openLogin(hash, caseCode) {
  rememberReturn({ hash, caseCode });
  location.hash = '#login';
}

events.on('session:expired', () => signedOut('Сессия закончилась. Войдите снова.'));
