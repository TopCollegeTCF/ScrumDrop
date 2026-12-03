'use strict';
// ScrumDrop — фронтенд, работающий с серверным API (/api).
// Баланс, коллекция, история, имя и аватарка хранятся на сервере в PostgreSQL.

const siteHeader = document.querySelector('body > header');
function updateHeaderOffset() {
  document.documentElement.style.scrollPaddingTop = siteHeader.offsetHeight + 'px';
}
updateHeaderOffset();
new ResizeObserver(updateHeaderOffset).observe(siteHeader);

const get = id => document.getElementById(id);
const API = document.querySelector('meta[name="scrumdrop-api"]')?.content || '/api';
const avatarCodes = ['prism', 'orbit', 'leaf', 'moon', 'eclipse'];
const dateFormat = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const numberFormat = new Intl.NumberFormat('ru-RU');

const state = { user: null, cases: [], inventory: [], history: [] };
let pendingTopUp = null;  // { amount, requestId }
let afterAuth = null;     // куда вернуться после входа: { hash, caseCode }
let gameHistoryRequest = 0;
let topUpHistoryRequest = 0;

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------
class ApiError extends Error {
  constructor(message, status, code, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function api(path, { method = 'GET', body } = {}) {
  let response;
  try {
    response = await fetch(API + path, {
      method,
      credentials: 'include',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('Сервер недоступен. Проверьте подключение и попробуйте ещё раз.', 0, 'network_error');
  }
  const data = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) {
    const error = data?.error;
    if (response.status === 401 && state.user && !path.startsWith('/auth/')) {
      signedOut('Сессия закончилась. Войдите снова.');
    }
    throw new ApiError(error?.message || 'Ошибка сервера (' + response.status + ')', response.status, error?.code, error?.details);
  }
  return data;
}

// crypto.randomUUID есть только на https/localhost; при входе по IP из локальной сети — запасной вариант.
function uuid() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
  return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
}

function plural(n, one, few, many) {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}
const coinWord = n => plural(n, 'монета', 'монеты', 'монет');
const coins = n => n + ' ' + coinWord(n);

function showNotice(text) {
  const notice = get('notice');
  notice.textContent = text || '';
  notice.hidden = !text;
}

// ---------------------------------------------------------------------------
// Загрузка данных
// ---------------------------------------------------------------------------
async function loadCatalog() {
  try {
    state.cases = (await api('/cases')).cases;
  } catch (error) {
    get('cases').replaceChildren(Object.assign(document.createElement('p'), { className: 'muted', textContent: 'Не удалось загрузить каталог. ' + error.message }));
    return;
  }
  renderCatalog();
  renderAvatarOptions();
}

async function loadSession() {
  try {
    state.user = (await api('/auth/session')).user;
  } catch (error) {
    state.user = null;
    showNotice(error.message);
  }
}

async function refreshAccount() {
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
  render();
  window.ScrumDropSkins?.refreshInventory();
  return true;
}

function signedOut(message) {
  state.user = null;
  state.inventory = [];
  state.history = [];
  render();
  if (message) showNotice(message);
  showPage();
}

// ---------------------------------------------------------------------------
// Отрисовка
// ---------------------------------------------------------------------------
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

function render() {
  const user = state.user;
  get('wallet').hidden = !user;
  const link = get('profile-link');
  get('profile-link-label').textContent = user ? 'Кабинет' : 'Войти';
  link.href = user ? '#account' : '#login';
  link.setAttribute('aria-label', user ? 'Личный кабинет' : 'Войти в аккаунт');
  get('admin-link').hidden = user?.role !== 'admin';
  showRecord();
  // poker.js следит за балансом и выходом из аккаунта.
  document.dispatchEvent(new CustomEvent('scrumdrop:user', { detail: user }));
  if (!user) return;

  get('balance').textContent = user.balance;
  get('balance-unit').textContent = coinWord(user.balance);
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

async function loadGameHistory() {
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

async function loadTopUpHistory() {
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

function renderCatalog() {
  const box = get('cases');
  box.replaceChildren();
  for (const item of state.cases) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'case';
    card.setAttribute('aria-haspopup', 'dialog');
    const img = document.createElement('img');
    img.src = item.image;
    img.alt = '';
    const label = document.createElement('strong');
    label.textContent = item.name;
    const price = document.createElement('span');
    price.className = 'case-price';
    price.textContent = `${numberFormat.format(item.price)} ${coinWord(item.price)}`;
    card.append(img, label, price);
    card.onpointermove = e => {
      if (e.pointerType === 'touch') return;
      const r = card.getBoundingClientRect();
      card.style.setProperty('--rx', (0.5 - (e.clientY - r.top) / r.height) * 8 + 'deg');
      card.style.setProperty('--ry', ((e.clientX - r.left) / r.width - 0.5) * 10 + 'deg');
    };
    card.onpointerleave = () => { card.style.removeProperty('--rx'); card.style.removeProperty('--ry'); };
    card.onclick = () => window.ScrumDropSkins.openCase(item);
    box.append(card);
  }
}

// Вход и регистрация
// ---------------------------------------------------------------------------
function fieldInput(form, field) {
  return field ? form.querySelector('[name="' + field + '"]') : null;
}

async function submitAuth(form, errorBox, path, body) {
  const button = form.querySelector('button');
  errorBox.textContent = '';
  button.disabled = true;
  try {
    const data = await api(path, { method: 'POST', body });
    state.user = data.user;
    form.reset();
    showNotice('');
    await refreshAccount();
    const target = afterAuth;
    afterAuth = null;
    location.hash = target?.hash || '#account';
    const box = target?.caseCode && state.cases.find(c => c.code === target.caseCode);
    if (box) window.ScrumDropSkins.openCase(box);
  } catch (error) {
    errorBox.textContent = error.message;
    fieldInput(form, error.details?.field)?.focus();
  } finally {
    button.disabled = false;
  }
}

get('login-form').onsubmit = event => {
  event.preventDefault();
  submitAuth(event.target, get('login-error'), '/auth/login', {
    login: get('login-name').value.trim(),
    password: get('login-password').value,
  });
};

get('register-form').onsubmit = event => {
  event.preventDefault();
  submitAuth(event.target, get('register-error'), '/auth/register', {
    username: get('reg-username').value.trim(),
    email: get('reg-email').value.trim(),
    password: get('reg-password').value,
  });
};

get('logout').onclick = async () => {
  try {
    await api('/auth/logout', { method: 'POST' });
  } catch (error) {
    showNotice(error.message);
    return;
  }
  afterAuth = null;
  history.replaceState(null, '', '#catalog');
  signedOut();
};

// ---------------------------------------------------------------------------
// Профиль: имя и аватарка
// ---------------------------------------------------------------------------
get('name-form').onsubmit = async event => {
  event.preventDefault();
  const input = get('nickname');
  const name = input.value.trim();
  if (!name) { input.setCustomValidity('Введите имя игрока'); input.reportValidity(); return; }
  try {
    state.user = (await api('/me', { method: 'PATCH', body: { displayName: name } })).user;
    render();
    get('saved').textContent = 'Имя сохранено';
  } catch (error) {
    get('saved').textContent = error.message;
  }
};
get('nickname').oninput = event => { event.target.setCustomValidity(''); get('saved').textContent = ''; };

function renderAvatarOptions() {
  const box = get('avatar-options');
  box.replaceChildren();
  for (const code of avatarCodes) {
    const item = state.cases.find(c => c.code === code);
    if (!item) continue;
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'avatar';
    input.value = code;
    input.setAttribute('aria-label', item.name);
    input.checked = state.user?.avatar === code;
    const image = document.createElement('img');
    image.src = item.image;
    image.alt = '';
    input.onchange = async () => {
      get('avatar').src = item.image;
      try {
        state.user = (await api('/me', { method: 'PATCH', body: { avatar: code } })).user;
        get('saved').textContent = 'Аватарка сохранена';
      } catch (error) {
        get('saved').textContent = error.message;
      }
      render();
    };
    label.append(input, image);
    box.append(label);
  }
}

// ---------------------------------------------------------------------------
// Пополнение (демо, виртуальные монеты)
// ---------------------------------------------------------------------------
const topUpDialog = get('card-demo');
const topUpForm = get('top-up-form');
const topUpRange = get('top-up-range');
const topUpInput = get('top-up-amount');
const topUpSubmit = get('top-up-submit');
const topUp = { max: 1_000_000, enabled: true, busy: false };

// Ползунок логарифмический: от 1 до миллиона каждый порядок (1–10, 10–100, …)
// занимает одинаковый отрезок, поэтому и 50, и 500 000 выставляются одинаково легко.
const TOP_UP_STEPS = 1000;
const topUpLog = () => Math.log(Math.max(topUp.max, 1));

function topUpFromPosition(position) {
  if (position <= 0) return 1;
  if (position >= TOP_UP_STEPS) return topUp.max;
  const raw = Math.exp(position / TOP_UP_STEPS * topUpLog());
  // Округляем до двух значащих цифр: 237 → 240, 45 678 → 46 000.
  const step = 10 ** Math.max(0, Math.floor(Math.log10(raw)) - 1);
  return Math.min(topUp.max, Math.max(1, Math.round(raw / step) * step));
}

function topUpToPosition(amount) {
  return topUp.max > 1 ? Math.round(Math.log(amount) / topUpLog() * TOP_UP_STEPS) : TOP_UP_STEPS;
}

function renderTopUpLimits() {
  const box = get('top-up-limits');
  if (box.dataset.max === String(topUp.max)) return;
  box.dataset.max = topUp.max;
  box.replaceChildren();
  const marks = topUp.max >= 1000 ? [0, 1 / 3, 2 / 3, 1] : [0, 1];
  for (const mark of marks) {
    const label = document.createElement('span');
    label.textContent = numberFormat.format(topUpFromPosition(mark * TOP_UP_STEPS));
    label.style.left = mark * 100 + '%';
    box.append(label);
  }
}

// Сумма из поля ввода: целое число от 1 до лимита, иначе null.
function topUpAmount() {
  const raw = topUpInput.value.trim();
  if (!/^\d+$/.test(raw)) return null;
  const amount = Number(raw);
  return amount >= 1 && amount <= topUp.max ? amount : null;
}

function renderTopUp() {
  const amount = topUpAmount();
  topUpInput.max = topUp.max;
  renderTopUpLimits();
  get('top-up-unit').textContent = coinWord(amount ?? 0);
  topUpInput.setAttribute('aria-invalid', amount === null ? 'true' : 'false');
  topUpSubmit.textContent = amount === null ? 'Пополнить' : 'Пополнить на ' + numberFormat.format(amount);
  topUpSubmit.disabled = topUp.busy || !topUp.enabled || amount === null;
  topUpRange.disabled = topUpInput.disabled = topUp.busy || !topUp.enabled;
  // Ползунок двигается вслед за ручным вводом; заливка дорожки — до текущего значения.
  if (amount !== null) {
    topUpRange.value = topUpToPosition(amount);
    topUpRange.setAttribute('aria-valuetext', coins(amount));
  }
  topUpRange.style.setProperty('--fill', Number(topUpRange.value) / TOP_UP_STEPS * 100 + '%');
}

function setTopUpAmount(amount) {
  topUpInput.value = Math.min(topUp.max, Math.max(1, Math.round(amount)));
  renderTopUp();
}

topUpRange.oninput = () => {
  get('top-up-status').textContent = '';
  setTopUpAmount(topUpFromPosition(Number(topUpRange.value)));
};

topUpInput.oninput = () => {
  const amount = topUpAmount();
  const raw = topUpInput.value.trim();
  get('top-up-status').textContent = amount !== null || raw === '' ? ''
    : 'Введите целое число от 1 до ' + numberFormat.format(topUp.max) + '.';
  renderTopUp();
};

// При уходе из поля приводим значение к допустимому диапазону.
topUpInput.onblur = () => {
  const value = Number(topUpInput.value);
  if (topUpInput.value.trim() === '' || !Number.isFinite(value)) setTopUpAmount(topUpFromPosition(Number(topUpRange.value)));
  else setTopUpAmount(value);
  get('top-up-status').textContent = '';
};

get('top-up').onclick = async () => {
  get('top-up-status').textContent = '';
  renderTopUp();
  if (!topUpDialog.open) topUpDialog.showModal();
  try {
    const wallet = await api('/wallet');
    if (wallet.topUp) {
      topUp.max = wallet.topUp.max;
      topUp.enabled = wallet.topUp.enabled;
      if (Number(topUpInput.value) > topUp.max) topUpInput.value = topUp.max;
      if (!topUp.enabled) get('top-up-status').textContent = 'Пополнение пока недоступно.';
      renderTopUp();
    }
  } catch {
    // Лимит не получили — работаем со значением по умолчанию, сервер всё равно проверит сумму.
  }
};

topUpForm.onsubmit = async event => {
  event.preventDefault();
  const amount = topUpAmount();
  if (amount === null || topUp.busy) return;
  if (!pendingTopUp || pendingTopUp.amount !== amount) pendingTopUp = { amount, requestId: uuid() };
  topUp.busy = true;
  renderTopUp();
  get('top-up-status').textContent = 'Пополняем…';
  try {
    const data = await api('/wallet/top-up', { method: 'POST', body: pendingTopUp });
    pendingTopUp = null;
    state.user.balance = data.balance;
    render();
    get('top-up-status').textContent = 'Начислено ' + numberFormat.format(amount) + ' ' + coinWord(amount) + '. Баланс: ' + numberFormat.format(data.balance) + '.';
    if (!get('top-ups-panel').hidden) void loadTopUpHistory();
  } catch (error) {
    if (error.status !== 0) pendingTopUp = null;
    get('top-up-status').textContent = error.message;
  } finally {
    topUp.busy = false;
    renderTopUp();
  }
};

renderTopUp();

// ---------------------------------------------------------------------------
// Навигация по разделам
// ---------------------------------------------------------------------------
function showPage() {
  const routes = { '#account': 'overview', '#collection': 'inventory', '#account/inventory': 'inventory', '#account/history': 'history', '#account/games': 'game-history', '#account/top-ups': 'top-ups', '#account/settings': 'settings' };
  const casinoRoutes = ['#slots', '#rocket'];
  let hash = location.hash;
  let reason = '';
  const isAdminHash = hash === '#admin' || hash.startsWith('#admin/');
  if ((routes[hash] || hash === '#poker' || hash === '#slots' || isAdminHash) && !state.user) {
    afterAuth = { hash };
    if (hash === '#poker') reason = 'Войдите, чтобы играть в покер: бай-ин списывается с баланса аккаунта.';
    else if (hash === '#slots') reason = 'Войдите, чтобы играть на виртуальные монеты с баланса аккаунта.';
    else if (isAdminHash) reason = 'Войдите под аккаунтом администратора.';
    else reason = 'Войдите, чтобы открыть личный кабинет.';
    hash = '#login';
    history.replaceState(null, '', hash);
  } else if (isAdminHash && state.user.role !== 'admin') {
    showNotice('Админ-панель доступна только администраторам.');
    hash = '#account';
    history.replaceState(null, '', hash);
  } else if ((hash === '#login' || hash === '#register') && state.user) {
    hash = '#account';
    history.replaceState(null, '', hash);
  }

  const tab = routes[hash];
  const inAccount = Boolean(tab);
  const authPage = hash === '#login' || hash === '#register';
  const activity = ['#games', '#upgrade', '#poker', ...casinoRoutes].find(h => h === hash);
  const catalogPage = hash === '#catalog';
  const adminPage = hash === '#admin' || hash.startsWith('#admin/');
  const homePage = !catalogPage && !inAccount && !authPage && !activity && !adminPage;
  get('home').hidden = !homePage;
  get('catalog').hidden = !catalogPage;
  get('games').hidden = activity !== '#games';
  get('upgrade').hidden = activity !== '#upgrade';
  get('poker').hidden = activity !== '#poker';
  for (const route of casinoRoutes) get(route.slice(1)).hidden = route !== activity;
  window.ScrumDropCasino?.route(activity);
  window.ScrumDropRocket?.route(activity);
  get('auth').hidden = !authPage;
  get('account').hidden = !inAccount;
  get('admin').hidden = !adminPage;
  if (adminPage) get('admin-link').setAttribute('aria-current', 'page');
  else get('admin-link').removeAttribute('aria-current');
  if (!inAccount && topUpDialog.open) topUpDialog.close();
  if (homePage) get('home-link').setAttribute('aria-current', 'page');
  else get('home-link').removeAttribute('aria-current');
  for (const link of document.querySelectorAll('.main-nav a')) {
    if (link.hash === (activity || (catalogPage ? hash : ''))) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  if (activity !== '#games') resetReaction();
  document.title = inAccount ? 'ScrumDrop — Личный кабинет' : catalogPage ? 'ScrumDrop — Каталог кейсов' : 'ScrumDrop — Главная';

  if (adminPage) {
    // Содержимое и заголовок вкладки отрисовывает admin.js.
    window.ScrumDropAdmin?.route(hash);
    window.scrollTo({ top: 0, behavior: 'instant' });
  } else if (authPage) {
    const register = hash === '#register';
    get('login-form').hidden = register;
    get('register-form').hidden = !register;
    get('auth-title').firstElementChild.textContent = register ? 'Регистрация' : 'Вход';
    get('auth-reason').textContent = reason;
    get('auth-reason').hidden = !reason;
    document.title = 'ScrumDrop — ' + (register ? 'Регистрация' : 'Вход');
    get('auth-title').focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: 'instant' });
  } else if (activity) {
    const heading = document.querySelector(activity + ' h1');
    document.title = 'ScrumDrop — ' + heading.textContent;
    heading.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: 'instant' });
    if (activity === '#upgrade') void window.ScrumDropSkins.showUpgrade();
    if (activity === '#poker') window.ScrumDropPoker?.open();
  } else if (inAccount) {
    get('nickname').value = state.user.displayName;
    get('saved').textContent = '';
    for (const link of document.querySelectorAll('.profile-nav a')) {
      if (routes[link.hash] === tab) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    get('overview').hidden = tab !== 'overview';
    get('inventory-panel').hidden = !['overview', 'inventory'].includes(tab);
    if (!get('inventory-panel').hidden) window.ScrumDropSkins.refreshInventory();
    get('history-panel').hidden = !['overview', 'history'].includes(tab);
    get('game-history-panel').hidden = tab !== 'game-history';
    get('top-ups-panel').hidden = tab !== 'top-ups';
    get('settings-panel').hidden = tab !== 'settings';
    document.querySelector('.spotlight').hidden = tab === 'game-history' || tab === 'top-ups';
    if (tab === 'game-history') {
      document.title = 'ScrumDrop — История игр';
      void loadGameHistory();
    }
    if (tab === 'top-ups') {
      document.title = 'ScrumDrop — История пополнений';
      void loadTopUpHistory();
    }
    const heading = document.querySelector('.profile-main section:not([hidden]) :is(h1,h2)');
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: 'instant' });
  } else {
    const heading = catalogPage ? get('catalog').querySelector('h1') : get('home-title');
    heading.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: 'instant' });
  }
}

// ---------------------------------------------------------------------------
// Мини-игра «Тест реакции». Рекорд игрока — на сервере, гостя — в браузере.
// ---------------------------------------------------------------------------
const gameButtons = document.querySelectorAll('.game-picker button');
for (const button of gameButtons) {
  button.onclick = () => {
    if (button.getAttribute('aria-pressed') === 'true') return;
    for (const item of gameButtons) {
      const selected = item === button;
      item.setAttribute('aria-pressed', String(selected));
      const game = get(item.getAttribute('aria-controls'));
      game.hidden = !selected;
      const auto = game.querySelector('.auto-throw input');
      if (auto && !selected) auto.checked = false;
    }
    resetReaction();
    document.dispatchEvent(new Event('gamechange'));
  };
}

const reaction = get('reaction');
const reactionStatus = get('reaction-status');
const recordKey = 'scrumdrop-reaction-v1';
let guestBest = Number(localStorage.getItem(recordKey)) || 0;
let timer;
let signalTime = 0;
function showRecord() {
  const best = state.user ? state.user.reactionBestMs : guestBest;
  get('reaction-record').textContent = best ? 'Рекорд · ' + best + ' мс' : '';
}
function resetReaction() {
  clearTimeout(timer);
  timer = undefined;
  signalTime = 0;
  reaction.classList.remove('ready');
  reaction.textContent = 'Начать';
  reactionStatus.textContent = 'Нажми «Начать» и дождись зелёного сигнала.';
}
async function saveRecord(time) {
  if (!state.user) {
    if (!guestBest || time < guestBest) {
      guestBest = time;
      localStorage.setItem(recordKey, guestBest);
    }
    showRecord();
    return;
  }
  try {
    const data = await api('/games/reaction', { method: 'POST', body: { timeMs: time } });
    state.user.reactionBestMs = data.bestMs;
  } catch (error) {
    reactionStatus.textContent += ' Рекорд не сохранён: ' + error.message;
  }
  showRecord();
}
reaction.onclick = () => {
  if (timer) {
    resetReaction();
    reactionStatus.textContent = 'Слишком рано. Попробуй ещё раз.';
  } else if (signalTime) {
    const time = Math.max(1, Math.round(performance.now() - signalTime));
    resetReaction();
    reactionStatus.textContent = 'Твоя реакция · ' + time + ' мс';
    saveRecord(time);
  } else {
    reactionStatus.textContent = 'Жди зелёного сигнала…';
    reaction.textContent = 'Жди…';
    timer = setTimeout(() => {
      timer = undefined;
      reaction.textContent = 'Сейчас!';
      reactionStatus.textContent = 'Нажимай!';
      reaction.classList.add('ready');
      signalTime = performance.now();
    }, 1100 + Math.random() * 1600);
  }
};

// ---------------------------------------------------------------------------
// Общие функции для других разделов (poker.js)
// ---------------------------------------------------------------------------
window.ScrumDrop = Object.freeze({
  api,
  /** Адрес API — для запросов, которые отдают или принимают файлы, а не JSON. */
  apiBase: API,
  uuid,
  coins,
  coinWord,
  showNotice,
  refreshAccount,
  openLogin(hash, caseCode) {
    afterAuth = { hash, caseCode };
    location.hash = '#login';
  },
  get user() { return state.user; },
  get inventory() { return state.inventory; },
  /** Баланс пришёл из другого раздела (например, после бай-ина в покере). */
  setBalance(balance) {
    if (!state.user || state.user.balance === balance) return;
    state.user.balance = balance;
    render();
  },
});

// ---------------------------------------------------------------------------
// Запуск
// ---------------------------------------------------------------------------
window.addEventListener('hashchange', () => {
  showPage();
  if (state.user && ['#account', '#account/inventory', '#account/history', '#upgrade'].includes(location.hash)) {
    void refreshAccount();
  }
});

(async () => {
  await Promise.all([loadCatalog(), loadSession()]);
  await refreshAccount();
  render();
  renderAvatarOptions();
  showPage();
})();

// ---------------------------------------------------------------------------
// Фоновая «аврора» на главном экране
// ---------------------------------------------------------------------------
const canvas = get('aurora');
const ctx = canvas.getContext('2d');
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
let width, height, active = true, frame, last = -100;
function draw(time) {
  const phase = reduced.matches ? 0 : time * 0.00016;
  ctx.clearRect(0,0,width,height);
  const mobile = width < 600;
  const overscan = 16;
  const spacing = mobile ? 4 : 5;
  const base = mobile ? 0.36 : 0.48;
  const amp = mobile ? 0.13 : 0.22;
  const count = Math.ceil((width + overscan * 2) / spacing);
  for (let strand=0;strand<38;strand++) {
    const v=(strand-18)/18;
    const green=Math.abs(v-.26)<.09;
    ctx.fillStyle=green?'rgba(150,241,46,.88)':v<-.5?'#3500d3':v<.27?'#9449ff':'#5424b8';
    ctx.globalAlpha=green?.88:.2+.53*(1-Math.abs(v));
    for(let i=0;i<count;i++){
      const x = i * spacing - overscan;
      const t = x / width;
      const angle=t*7.1+phase*.32+v*.82;
      const y=height*(base+amp*Math.sin(angle)+.14*Math.sin(t*10-phase*.22)+v*(.09+.07*Math.cos(t*8+phase)));
      const size=1.25+(1-Math.abs(v))*1.4;
      ctx.fillRect(x,y,size,size*.64);
      if((strand+i)%4===0)ctx.fillRect(x+size/2,y-size*.45,.8,size*1.5);
    }
  }
  ctx.globalAlpha=1;
}
function tick(time){
  if(time-last>45){draw(time);last=time}
  if(active&&!reduced.matches&&!document.hidden)frame=requestAnimationFrame(tick);
}
function refresh(){
  cancelAnimationFrame(frame);
  const rect=canvas.getBoundingClientRect();width=rect.width;height=rect.height;
  const scale=Math.min(devicePixelRatio||1,2);
  canvas.width=Math.round(width*scale);canvas.height=Math.round(height*scale);
  ctx.setTransform(scale,0,0,scale,0,0);draw(performance.now());
  if(active&&!reduced.matches&&!document.hidden)frame=requestAnimationFrame(tick);
}
new ResizeObserver(refresh).observe(canvas);
new IntersectionObserver(entries=>{active=entries[0].isIntersecting;refresh()}).observe(canvas);
reduced.addEventListener('change',refresh);
document.addEventListener('visibilitychange',refresh);
