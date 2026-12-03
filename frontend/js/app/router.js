// Маршрутизация по адресу после # (location.hash): какой раздел показать,
// куда отправить гостя и как назвать вкладку браузера.
import { get } from '../core/dom.js';
import { events } from '../core/events.js';
import { showNotice } from '../core/notice.js';
import { section } from '../core/sections.js';
import { refreshAccount, rememberReturn } from '../core/session.js';
import { state } from '../core/store.js';
import { loadGameHistory, loadTopUpHistory } from '../features/account/account.js';

export function showPage() {
  const routes = { '#account': 'overview', '#collection': 'inventory', '#account/inventory': 'inventory', '#account/history': 'history', '#account/games': 'game-history', '#account/top-ups': 'top-ups', '#account/settings': 'settings' };
  const casinoRoutes = ['#slots', '#rocket'];
  let hash = location.hash;
  let reason = '';
  const isAdminHash = hash === '#admin' || hash.startsWith('#admin/');
  if ((routes[hash] || hash === '#poker' || hash === '#slots' || isAdminHash) && !state.user) {
    rememberReturn({ hash });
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
  section('slots')?.route(activity);
  section('rocket')?.route(activity);
  get('auth').hidden = !authPage;
  get('account').hidden = !inAccount;
  get('admin').hidden = !adminPage;
  if (adminPage) get('admin-link').setAttribute('aria-current', 'page');
  else get('admin-link').removeAttribute('aria-current');
  if (homePage) get('home-link').setAttribute('aria-current', 'page');
  else get('home-link').removeAttribute('aria-current');
  for (const link of document.querySelectorAll('.main-nav a')) {
    if (link.hash === (activity || (catalogPage ? hash : ''))) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  events.emit('route:changed', { hash, activity, inAccount });
  document.title = inAccount ? 'ScrumDrop — Личный кабинет' : catalogPage ? 'ScrumDrop — Каталог кейсов' : 'ScrumDrop — Главная';

  if (adminPage) {
    // Содержимое и заголовок вкладки отрисовывает раздел admin.
    section('admin')?.route(hash);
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
    if (activity === '#upgrade') void section('skins').showUpgrade();
    if (activity === '#poker') section('poker')?.open();
  } else if (inAccount) {
    get('nickname').value = state.user.displayName;
    get('saved').textContent = '';
    for (const link of document.querySelectorAll('.profile-nav a')) {
      if (routes[link.hash] === tab) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    get('overview').hidden = tab !== 'overview';
    get('inventory-panel').hidden = !['overview', 'inventory'].includes(tab);
    if (!get('inventory-panel').hidden) section('skins').refreshInventory();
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

window.addEventListener('hashchange', () => {
  showPage();
  if (state.user && ['#account', '#account/inventory', '#account/history', '#upgrade'].includes(location.hash)) {
    void refreshAccount();
  }
});

// Вышли из аккаунта или сессия закончилась — показываем страницу заново (закрытые разделы уведут на вход).
events.on('session:ended', showPage);
