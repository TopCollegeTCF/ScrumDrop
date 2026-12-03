// Мини-игры: переключатель игр и «Тест реакции». Рекорд игрока — на сервере, гостя — в браузере.
import { api } from '../../core/api.js';
import { get } from '../../core/dom.js';
import { events } from '../../core/events.js';
import { registerSection } from '../../core/sections.js';
import { state } from '../../core/store.js';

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
    events.emit('games:switched');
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

events.on('account:changed', showRecord);
// Ушли со страницы мини-игр — незаконченная попытка сбрасывается.
events.on('route:changed', ({ activity }) => {
  if (activity !== '#games') resetReaction();
});

registerSection('reaction', { reset: resetReaction });
