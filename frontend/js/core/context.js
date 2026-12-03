// Контекст приложения для разделов: всё общее, что им нужно, в одном объекте.
// Разделы импортируют его — глобальных объектов в window больше нет.
import { api, apiBase, uuid } from './api.js';
import { coinWord, coins } from './format.js';
import { showNotice } from './notice.js';
import { openLogin, refreshAccount, setBalance } from './session.js';
import { state } from './store.js';

export const SD = Object.freeze({
  api,
  apiBase,
  uuid,
  coins,
  coinWord,
  showNotice,
  refreshAccount,
  openLogin,
  setBalance,
  get user() { return state.user; },
  get inventory() { return state.inventory; },
});
