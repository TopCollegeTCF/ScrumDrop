// Пополнение баланса (демо, виртуальные монеты): диалог с логарифмическим ползунком.
import { api, uuid } from '../../core/api.js';
import { get } from '../../core/dom.js';
import { events } from '../../core/events.js';
import { coinWord, coins, numberFormat } from '../../core/format.js';
import { setBalance } from '../../core/session.js';
import { loadTopUpHistory } from './account.js';

let pendingTopUp = null; // { amount, requestId }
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
    setBalance(data.balance);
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

// Диалог пополнения живёт в кабинете: при уходе из кабинета закрываем его.
events.on('route:changed', ({ inAccount }) => {
  if (!inAccount && topUpDialog.open) topUpDialog.close();
});
