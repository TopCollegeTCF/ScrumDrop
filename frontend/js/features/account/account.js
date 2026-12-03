// Личный кабинет: обзор, история кейсов, история игр и пополнений.
import { api } from '../../core/api.js';
import { get } from '../../core/dom.js';
import { events } from '../../core/events.js';
import { coinWord, dateFormat, numberFormat } from '../../core/format.js';
import { state } from '../../core/store.js';

let gameHistoryRequest = 0;
let topUpHistoryRequest = 0;

function showList(id, values, empty) {
  const panel = get(id);
  panel.textContent = empty;
  if (!values.length) return;
  const list = document.createElement('ul');
  for (const value of values) {
    const li = document.createElement('li');
    li.textContent = value;
    list.append(li);
  }
  panel.replaceChildren(list);
}

function renderAccount() {
  const user = state.user;
  if (!user) return;

  get('coins').textContent = user.balance;
  get('coins-unit').textContent = coinWord(user.balance);
  get('opened').textContent = user.stats.opened;
  get('unique').textContent = user.stats.uniqueItems;
  get('player').textContent = user.displayName;
  get('avatar').src = user.avatarImage || 'assets/cases/5.jpg';
  get('account-login').textContent = user.username;
  get('account-email').textContent = user.email;
  for (const input of document.querySelectorAll('#avatar-options input')) input.checked = input.value === user.avatar;

  const last = state.history[0];
  get('feature-title').textContent = last ? 'Последнее открытие' : 'Кейс из каталога';
  get('feature-name').textContent = last ? last.case.name : (state.cases[0]?.name || 'Орбита');
  get('feature-reward').textContent = last ? 'Награда · ' + last.item.name : '';
  get('feature-img').src = last ? last.case.image : (state.cases[0]?.image || 'assets/cases/0.jpg');

  showList('log', state.history.map(row => dateFormat.format(new Date(row.openedAt)) + ' · ' + row.case.name + ' · ' + row.item.name + ' · −' + row.price), 'Кейсы ещё не открывались.');
}

export async function loadGameHistory() {
  const userId = state.user?.id;
  if (!userId) return;
  const request = ++gameHistoryRequest;
  const current = () => request === gameHistoryRequest && userId === state.user?.id;
  const status = get('game-history-status');
  const table = get('game-history-table');
  table.hidden = true;
  status.hidden = false;
  status.textContent = 'Загружаем ставки…';
  try {
    const { games } = await api('/me/game-history');
    if (!current()) return;
    get('game-history-rows').replaceChildren(...games.map(gameHistoryRow));
    table.hidden = !games.length;
    status.hidden = Boolean(games.length);
    status.textContent = games.length ? '' : 'Здесь появятся ваши ставки и выигрыши.';
  } catch (error) {
    if (current()) status.textContent = error.message;
  }
}

export async function loadTopUpHistory() {
  const userId = state.user?.id;
  if (!userId) return;
  const request = ++topUpHistoryRequest;
  const current = () => request === topUpHistoryRequest && userId === state.user?.id;
  const status = get('top-ups-status');
  const table = get('top-ups-table');
  table.hidden = true;
  status.hidden = false;
  status.textContent = 'Загружаем пополнения…';
  try {
    const { items } = await api('/wallet/top-ups');
    if (!current()) return;
    get('top-ups-rows').replaceChildren(...items.map(topUpHistoryRow));
    table.hidden = !items.length;
    status.hidden = Boolean(items.length);
    status.textContent = items.length ? '' : 'Пополнений пока не было. Нажмите «Пополнить» в обзоре кабинета.';
  } catch (error) {
    if (current()) {
      status.hidden = false;
      status.textContent = error.message;
    }
  }
}

function topUpHistoryRow(item) {
  const row = document.createElement('tr');
  const identity = document.createElement('div');
  identity.className = 'game-history-name';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS(svg.namespaceURI, 'use');
  svg.classList.add('game-history-icon');
  svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', item.source === 'admin' ? '#icon-shield' : '#icon-coin');
  svg.append(use);
  const label = document.createElement('div');
  const name = document.createElement('strong');
  name.textContent = item.source === 'admin' ? 'Начисление администратора' : 'Пополнение';
  const date = document.createElement('time');
  date.dateTime = item.createdAt;
  date.textContent = dateFormat.format(new Date(item.createdAt));
  label.append(name, date);
  identity.append(svg, label);
  row.insertCell().append(identity);
  row.insertCell().textContent = numberFormat.format(item.balanceAfter);
  const amount = row.insertCell();
  amount.dataset.result = 'won';
  amount.textContent = '+' + numberFormat.format(item.amount);
  return row;
}

function gameHistoryRow(game) {
  const row = document.createElement('tr');
  const gameCell = row.insertCell();
  const identity = document.createElement('div');
  identity.className = 'game-history-name';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const use = document.createElementNS(svg.namespaceURI, 'use');
  svg.classList.add('game-history-icon');
  svg.setAttribute('aria-hidden', 'true');
  use.setAttribute('href', '#icon-' + (['slots', 'rocket', 'poker'].includes(game.code) ? game.code : 'games'));
  svg.append(use);
  const label = document.createElement('div');
  const name = document.createElement('strong');
  name.textContent = game.name;
  const date = document.createElement('time');
  date.dateTime = game.createdAt;
  date.textContent = dateFormat.format(new Date(game.createdAt));
  label.append(name, date);
  identity.append(svg, label);
  gameCell.append(identity);
  row.insertCell().textContent = numberFormat.format(game.amount);
  const payout = row.insertCell();
  payout.dataset.result = game.status;
  if (game.status === 'pending') payout.textContent = 'В игре';
  else if (game.status === 'void') payout.textContent = `${numberFormat.format(game.payout)} · возврат`;
  else payout.textContent = numberFormat.format(game.payout);
  return row;
}

events.on('account:changed', renderAccount);
