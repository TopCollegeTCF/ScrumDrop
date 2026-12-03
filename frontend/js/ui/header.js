// Шапка сайта: отступ прокрутки под фиксированную шапку, баланс и ссылки «Войти»/«Кабинет»/«Админка».
import { get } from '../core/dom.js';
import { events } from '../core/events.js';
import { coinWord } from '../core/format.js';

const siteHeader = document.querySelector('body > header');
function updateHeaderOffset() {
  document.documentElement.style.scrollPaddingTop = siteHeader.offsetHeight + 'px';
}
updateHeaderOffset();
new ResizeObserver(updateHeaderOffset).observe(siteHeader);

function renderHeader({ user }) {
  get('wallet').hidden = !user;
  const link = get('profile-link');
  get('profile-link-label').textContent = user ? 'Кабинет' : 'Войти';
  link.href = user ? '#account' : '#login';
  link.setAttribute('aria-label', user ? 'Личный кабинет' : 'Войти в аккаунт');
  get('admin-link').hidden = user?.role !== 'admin';
  if (!user) return;
  get('balance').textContent = user.balance;
  get('balance-unit').textContent = coinWord(user.balance);
}

events.on('account:changed', renderHeader);
