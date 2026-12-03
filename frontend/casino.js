'use strict';

(() => {
  const SD = window.ScrumDrop;
  const stakeControls = window.ScrumDropStake;
  const $ = id => document.getElementById(id);
  const make = (name, value) => Object.assign(document.createElement(name), { textContent: value });
  const format = new Intl.NumberFormat('ru-RU');
  const decimals = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const factor = value => '×' + decimals.format(value / 100);
  const coins = value => format.format(value) + ' ' + SD.coinWord(value);
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const symbols = {
    cherry: ['Вишня', `<path d="M11 18c0-6 4-9 7-13 3 4 4 8 4 11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
      <path d="M17 7c1-3 5-5 9-4-1 4-5 6-9 4Z" opacity=".8"/><circle cx="10" cy="22" r="6"/><circle cx="23" cy="21" r="6"/><path d="M7 21c0-1 .6-2 2-2m11 1c0-1 .6-2 2-2" fill="none" stroke="#fff" stroke-opacity=".6" stroke-width="1.6" stroke-linecap="round"/>`],
    lemon: ['Лимон', `<path d="M5 18C6 10 13 5 20 6c2 .2 3 .7 4 1 2-.8 4-.5 4 1 .2.9-.5 2-1 3 .5 7-5 14-13 15-2 .2-4-.2-5-.8-2 1-4 .7-4-.8 0-.8.5-2 .9-2.6C5.3 20.8 5 19.5 5 18Z"/>
      <path d="M10 19c.6-4 3-7 7-8" fill="none" stroke="#fff" stroke-opacity=".65" stroke-width="1.7" stroke-linecap="round"/>`],
    bell: ['Колокол', `<path d="M14 5a2 2 0 1 1 4 0v1a7 7 0 0 1 5 7v5l3 4a1 1 0 0 1-.8 1.6H6.8A1 1 0 0 1 6 22l3-4v-5a7 7 0 0 1 5-7V5Z"/><path d="M12.5 25h7a3.5 3.5 0 0 1-7 0Z" opacity=".75"/>
      <path d="M12 17v-4c0-1.6.7-3 2-3.8" fill="none" stroke="#fff" stroke-opacity=".6" stroke-width="1.7" stroke-linecap="round"/>`],
    star: ['Звезда', `<path d="m16 3 4 8 9 1.3-6.5 6.4 1.5 9.1-8-4.3-8 4.3 1.5-9.1L3 12.3l9-1.3Z" stroke="currentColor" stroke-linejoin="round" stroke-width="1.5"/><path d="m16 6 .2 10.1 8.7-2.5-5.3-.9Z" fill="#fff" opacity=".35"/>`],
    gem: ['Кристалл', `<path d="M9 5h14l6 8-13 14L3 13Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M4 13h24M9 6l3 7 4 13 4-13 3-7m-11 7 4-8 4 8" fill="none" stroke="#0d293e" stroke-opacity=".55" stroke-width="1.4" stroke-linejoin="round"/>`],
    seven: ['Семёрка', `<path d="M6 5h20v5L15 27H9l11-17H6z"/><path d="M8 7h15" fill="none" stroke="#fff" stroke-opacity=".65" stroke-linecap="round" stroke-width="1.6"/>`],
    wild: ['Wild', `<path d="m4 10 6 4 6-8 6 8 6-4-3 13H7zM7 25h18v2H7z"/><circle cx="4" cy="9" r="2"/><circle cx="16" cy="5" r="2"/><circle cx="28" cy="9" r="2"/><path d="m16 15 3 3-3 3-3-3Z" fill="#fff" opacity=".62"/>`],
    scatter: ['Scatter', `<circle cx="16" cy="16" r="9"/><ellipse cx="16" cy="16" rx="14" ry="4.7" transform="rotate(-28 16 16)" fill="none" stroke="currentColor" stroke-width="2"/><path d="m16 10 1.4 4.6L22 16l-4.6 1.4L16 22l-1.4-4.6L10 16l4.6-1.4Z" fill="#fff" opacity=".8"/>`],
  };
  const emptyGrid = ['cherry', 'star', 'gem', 'seven', 'wild', 'bell', 'scatter', 'cherry', 'lemon'];
  const symbolCodes = Object.keys(symbols);
  const reelColumns = [0, 1, 2];
  const reelCycleLength = 6;
  const lineNames = ['Верхняя', 'Средняя', 'Нижняя', 'Диагональ ↘', 'Диагональ ↗'];
  const svgNamespace = 'http://www.w3.org/2000/svg';
  let active = null;
  let account = null;
  let sessionVersion = 0;

  function game(code) {
    const root = $(code);
    const form = root.querySelector('form');
    return {
      code, root, form, input: form.elements.amount, submit: form.querySelector('[type=submit]'),
      result: root.querySelector('[data-result]'), error: root.querySelector('[data-error]'),
      reload: root.querySelector('[data-reload]'), presets: root.querySelector('[data-presets]'),
      historyList: root.querySelector('[data-history]'), empty: root.querySelector('[data-empty]'),
      data: null, request: null, busy: false,
    };
  }

  const slots = game('slots');
  const autoButton = $('slots-auto');
  let autoPlay = null;
  slots.presets.innerHTML = stakeControls.buttons(true);
  const grid = $('slots-grid');
  let displayedGrid = emptyGrid;
  const reels = $('slots-frame');
  const lines = $('slots-lines');
  const winningLines = $('slots-winning-lines');
  const soundButton = $('slots-sound');
  const Audio = window.AudioContext ?? window.webkitAudioContext;
  let audio;
  let soundOn = true;
  try { soundOn = localStorage.getItem('scrumdrop-slots-sound') !== 'off'; } catch {}
  soundButton.hidden = !Audio;
  soundButton.setAttribute('aria-pressed', String(soundOn));

  function prepareSound() {
    if (!soundOn || !Audio) return;
    try {
      audio ??= new Audio();
      if (audio.state === 'suspended') void audio.resume().catch(() => {});
    } catch {}
  }

  soundButton.addEventListener('click', () => {
    soundOn = !soundOn;
    soundButton.setAttribute('aria-pressed', String(soundOn));
    try { localStorage.setItem('scrumdrop-slots-sound', soundOn ? 'on' : 'off'); } catch {}
    prepareSound();
  });

  // «Последние вращения» можно свернуть: выбор запоминается в браузере.
  const historyToggle = $('slots-history-toggle');
  const historyBody = $('slots-history-body');
  let historyOn = true;
  try { historyOn = localStorage.getItem('scrumdrop-slots-history') !== 'off'; } catch {}
  function showHistoryPanel() {
    historyToggle.setAttribute('aria-checked', String(historyOn));
    historyToggle.firstElementChild.textContent = historyOn ? 'Вкл' : 'Выкл';
    historyToggle.title = historyOn ? 'Скрыть последние вращения' : 'Показать последние вращения';
    historyBody.hidden = !historyOn;
  }
  historyToggle.addEventListener('click', () => {
    historyOn = !historyOn;
    try { localStorage.setItem('scrumdrop-slots-history', historyOn ? 'on' : 'off'); } catch {}
    showHistoryPanel();
  });
  showHistoryPanel();

  function celebrate(frame) {
    if (!frame.payout || active !== slots || document.hidden) return;
    reels.classList.add('is-paying');
    if (!soundOn || audio?.state !== 'running') return;
    const now = audio.currentTime;
    for (const [index, frequency] of [523.25, 659.25, 783.99, 1046.5].entries()) {
      const start = now + .065 * index;
      const oscillator = audio.createOscillator();
      const volume = audio.createGain();
      oscillator.type = 'triangle';
      oscillator.frequency.value = frequency;
      volume.gain.setValueAtTime(.001, start);
      volume.gain.linearRampToValueAtTime(.06, start + .018);
      volume.gain.exponentialRampToValueAtTime(.001, start + .24);
      oscillator.connect(volume).connect(audio.destination);
      oscillator.start(start);
      oscillator.stop(start + .24);
      oscillator.onended = () => { oscillator.disconnect(); volume.disconnect(); };
    }
  }

  function setResult(game, message, tone = '') {
    if (game.result.textContent !== message) game.result.textContent = message;
    game.result.dataset.tone = tone;
  }

  function setError(game, message = '', retry = false) {
    game.error.hidden = !message;
    game.error.textContent = message;
    game.reload.hidden = !retry;
  }

  function controls(game) {
    const { data } = game;
    const balance = SD.user?.balance ?? 0;
    const canBet = data?.isActive && balance >= data.minBet;
    game.submit.disabled = game.busy || Boolean(autoPlay) || (!game.request && !canBet);
    game.input.disabled = game.busy || Boolean(autoPlay) || Boolean(game.request) || !canBet;
    autoButton.disabled = !autoPlay && (game.busy || Boolean(game.request) || !canBet);
    autoButton.textContent = autoPlay ? 'Стоп' : 'Автопрокрутка';
    if (data) {
      const max = Math.min(data.maxBet, balance);
      game.input.min = data.minBet;
      game.input.max = Math.max(data.minBet, max);
    }
    for (const preset of game.presets.children) preset.disabled = game.input.disabled;
    if (game.busy) game.submit.textContent = 'Подождите…';
    else if (game.request) game.submit.textContent = 'Повторить запрос';
    else if (data?.isActive && balance < data.minBet) game.submit.textContent = 'Недостаточно монет';
    else game.submit.textContent = 'Крутить барабаны';
  }

  function setData(game, data) {
    game.data = data;
    if (!game.request && (!game.input.value || Number(game.input.value) < data.minBet)) game.input.value = data.minBet;
    SD.setBalance(data.balance);
    controls(game);
    if (!data.isActive) setError(game, 'Игра временно отключена.');
  }

  function renderHistory(game) {
    const rows = game.data?.history ?? [];
    game.empty.hidden = Boolean(rows.length);
    game.historyList.replaceChildren(...rows.map(round => {
      const entry = make('li', '');
      const detail = make('div', '');
      const grids = make('span', '');
      grids.className = 'slot-history-grids';
      for (const [index, codes] of round.grids.entries()) {
        const symbolsGrid = make('span', '');
        symbolsGrid.className = 'slot-history-grid';
        symbolsGrid.setAttribute('role', 'img');
        const label = codes.map(code => symbols[code][0]).join(', ');
        symbolsGrid.setAttribute('aria-label', index ? `Бонус ${index}: ${label}` : label);
        symbolsGrid.title = label;
        symbolsGrid.append(...codes.map(symbolIcon));
        grids.append(symbolsGrid);
      }
      detail.append(grids, make('small', 'Ставка ' + coins(round.amount)));
      const payout = make('output', (round.payout ? '+' : '') + coins(round.payout));
      payout.setAttribute('aria-label', 'Выплата');
      payout.dataset.tone = round.payout ? 'win' : 'loss';
      entry.append(detail, payout);
      return entry;
    }));
  }

  function addToHistory(game, round) {
    game.data.history = [round, ...game.data.history.filter(previous => previous.id !== round.id)].slice(0, 8);
    renderHistory(game);
  }

  function symbolIcon(code) {
    const icon = make('span', '');
    icon.className = 'slot-symbol';
    icon.dataset.symbol = code;
    icon.setAttribute('aria-hidden', 'true');
    const svg = document.createElementNS(svgNamespace, 'svg');
    svg.setAttribute('viewBox', '0 0 32 32');
    svg.innerHTML = symbols[code][1];
    icon.append(svg);
    return icon;
  }

  function paintLines(wins) {
    lines.replaceChildren(...wins.map(({ line, cells }) => {
      const path = document.createElementNS(svgNamespace, 'polyline');
      path.setAttribute('points', cells.map(cell => `${50 + (cell % 3) * 100},${50 + Math.floor(cell / 3) * 100}`).join(' '));
      path.dataset.line = line;
      return path;
    }));
    winningLines.replaceChildren(...wins.map(({ line, multiplier }) => {
      const item = make('li', `${lineNames[line]} ${factor(multiplier)}`);
      item.dataset.line = line;
      return item;
    }));
    winningLines.hidden = !wins.length;
  }

  function slotCell(code) {
    const cell = make('div', '');
    cell.className = 'slot-cell';
    cell.append(symbolIcon(code), make('strong', symbols[code][0]));
    return cell;
  }

  function reelCodes(codes, column) {
    return [codes[column], codes[column + 3], codes[column + 6]];
  }

  function paintReels(cellsForColumn) {
    grid.replaceChildren(...reelColumns.map(column => {
      const reel = make('div', '');
      reel.className = 'slot-reel';
      const track = make('div', '');
      track.className = 'slot-track';
      track.append(...cellsForColumn(column));
      reel.append(track);
      return reel;
    }));
  }

  function paintSlots(frame) {
    displayedGrid = frame?.grid ?? emptyGrid;
    const wins = frame?.wins ?? [];
    const highlighted = new Set(wins.flatMap(line => line.cells));
    const bonus = frame?.scatters >= (slots.data?.rules.scatterCount ?? 3);
    grid.classList.remove('is-spinning');
    grid.removeAttribute('aria-hidden');
    reels.classList.remove('is-paying');
    paintReels(column => reelCodes(displayedGrid, column).map((code, row) => {
      const cell = slotCell(code);
      cell.classList.toggle('is-win', highlighted.has(row * 3 + column));
      cell.classList.toggle('is-bonus', code === 'scatter' && bonus);
      return cell;
    }));
    paintLines(wins);
  }

  function startReels() {
    if (reducedMotion.matches) {
      paintSlots({ grid: displayedGrid });
      return;
    }
    reels.classList.remove('is-paying');
    paintLines([]);
    paintReels(column => {
      const visible = reelCodes(displayedGrid, column);
      const cycle = [...visible, ...reelColumns.map(() => symbolCodes[Math.floor(Math.random() * symbolCodes.length)])];
      return [...cycle, ...visible].map(slotCell);
    });
    grid.setAttribute('aria-hidden', 'true');
    grid.classList.add('is-spinning');
  }

  async function stopReels(frame) {
    if (reducedMotion.matches || !grid.classList.contains('is-spinning')) return;
    const tracks = [...grid.querySelectorAll('.slot-track')];
    const offsets = tracks.map(track => (track.getAnimations()[0]?.effect.getComputedTiming().progress ?? 0) * reelCycleLength);
    grid.classList.remove('is-spinning');
    await Promise.allSettled(tracks.map((track, column) => {
      const end = track.children.length;
      track.append(...reelCodes(frame.grid, column).map(slotCell));
      return track.animate([
        { transform: `translateY(calc(-${offsets[column]} * var(--slot-step)))` },
        { transform: `translateY(calc(-${end} * var(--slot-step)))` },
      ], { duration: 460 + column * 95, easing: 'cubic-bezier(.15, .55, .35, 1)', fill: 'forwards' }).finished;
    }));
  }

  function paintPaytable(rules) {
    $('slots-paytable').replaceChildren(...rules.symbols.map(({ code, multiplier }) => {
      const entry = make('li', '');
      entry.append(symbolIcon(code), make('span', symbols[code][0]), make('strong', multiplier ? factor(multiplier) : 'Бонус'));
      return entry;
    }));
  }

  function finishSlots(round, animateWin = false) {
    const { spins } = round.result;
    const frame = spins.findLast(spin => spin.wins.length) ?? spins.at(-1);
    paintSlots(frame);
    if (animateWin) celebrate(frame);
    $('slots-mode').textContent = round.result.bonus ? 'Бонус завершён' : `${slots.data.rules.lines.length} линий`;
    const note = round.result.bonus ? `Выплата за раунд и бонус: ${coins(round.payout)}.` :
      round.payout ? `Выплата ${coins(round.payout)} · выигрышных линий: ${round.result.spins[0].wins.length}` : 'Выигрышных линий нет.';
    setResult(slots, note, round.payout ? 'win' : 'loss');
  }

  const delay = ms => new Promise(resolve => setTimeout(resolve, reducedMotion.matches ? Math.min(ms, 140) : ms));

  async function spin(stake, token) {
    $('slots-mode').textContent = 'Вращение';
    setResult(slots, 'Барабаны вращаются…');
    startReels();
    const [data] = await Promise.all([SD.api('/slots/spin', { method: 'POST', body: stake }), delay(360)]);
    if (token !== sessionVersion) return;
    slots.request = null;
    SD.setBalance(data.balance);
    const { round } = data;
    await stopReels(round.result.spins[0]);
    if (token !== sessionVersion) return;
    if (round.result.bonus) {
      const frames = round.result.spins;
      paintSlots(frames[0]);
      celebrate(frames[0]);
      $('slots-mode').textContent = 'Scatter';
      setResult(slots, `Открыто ${frames.length - 1} бесплатных вращения!`, 'win');
      for (let i = 1; i < frames.length; i++) {
        await delay(700);
        if (token !== sessionVersion) return;
        $('slots-mode').textContent = `Бонус ${i} / ${frames.length - 1}`;
        startReels();
        await delay(210);
        if (token !== sessionVersion) return;
        await stopReels(frames[i]);
        if (token !== sessionVersion) return;
        paintSlots(frames[i]);
        celebrate(frames[i]);
        setResult(slots, frames[i].payout ? `Выплата ${coins(frames[i].payout)}` : 'Без выплаты в этом вращении.', frames[i].payout ? 'win' : '');
      }
      await delay(480);
      if (token !== sessionVersion) return;
    }
    slots.data.latest = round;
    finishSlots(round, !round.result.bonus);
    addToHistory(slots, { ...round, grids: round.result.spins.map(frame => frame.grid) });
  }

  async function load(game) {
    if (game.busy || !SD.user) return;
    const token = sessionVersion;
    game.busy = true;
    controls(game);
    setError(game);
    try {
      const data = await SD.api('/' + game.code);
      if (token !== sessionVersion) return;
      setData(game, data);
      renderHistory(game);
      paintPaytable(data.rules);
      if (data.latest) finishSlots(data.latest);
    } catch (error) {
      if (token === sessionVersion) setError(game, error.message, true);
    } finally {
      if (token === sessionVersion) {
        game.busy = false;
        controls(game);
      }
    }
  }

  function stakeError(game, error) {
    if (error.status && error.status < 500) game.request = null;
    if (typeof error.details?.balance === 'number') SD.setBalance(error.details.balance);
    if (slots.data.latest) finishSlots(slots.data.latest);
    else {
      paintSlots();
      $('slots-mode').textContent = `${slots.data.rules.lines.length} линий`;
      setResult(slots, 'Выберите ставку, чтобы запустить барабаны.');
    }
    setError(game, error.message);
  }

  async function submitSpin(amount) {
    const token = sessionVersion;
    slots.request ??= { amount, requestId: SD.uuid() };
    slots.busy = true;
    controls(slots);
    setError(slots);
    try {
      await spin(slots.request, token);
      return token === sessionVersion;
    } catch (error) {
      if (token === sessionVersion) stakeError(slots, error);
      return false;
    } finally {
      if (token === sessionVersion) {
        slots.busy = false;
        controls(slots);
      }
    }
  }

  slots.presets.addEventListener('click', event => {
    const preset = event.target.closest('button[data-stake]');
    if (preset) slots.input.value = stakeControls.adjust(slots.input.valueAsNumber, preset.dataset.stake, Number(slots.input.min), Number(slots.input.max));
  });
  slots.reload.addEventListener('click', () => load(slots));
  slots.form.addEventListener('submit', event => {
    event.preventDefault();
    if (slots.busy || autoPlay || !slots.data) return;
    prepareSound();
    void submitSpin(slots.input.valueAsNumber);
  });

  autoButton.addEventListener('click', async () => {
    if (autoPlay) {
      autoPlay = null;
      controls(slots);
      return;
    }
    if (autoButton.disabled || !slots.form.reportValidity()) return;
    prepareSound();
    const run = { amount: slots.input.valueAsNumber };
    autoPlay = run;
    const canContinue = () => autoPlay === run && slots.data?.isActive && (SD.user?.balance ?? 0) >= run.amount;
    try {
      while (canContinue()) {
        if (!await submitSpin(run.amount) || !canContinue()) break;
        await delay(450);
      }
    } finally {
      if (autoPlay === run) {
        autoPlay = null;
        controls(slots);
      }
    }
  });

  document.addEventListener('scrumdrop:user', ({ detail }) => {
    if (account !== (detail?.id ?? null)) {
      account = detail?.id ?? null;
      sessionVersion += 1;
      autoPlay = null;
      slots.data = slots.request = null;
      slots.busy = false;
      slots.input.value = 10;
      setError(slots);
      renderHistory(slots);
      paintSlots();
      $('slots-mode').textContent = '5 линий';
      setResult(slots, 'Выберите ставку, чтобы запустить барабаны.');
    }
    controls(slots);
  });

  paintSlots();
  window.ScrumDropCasino = Object.freeze({
    route(hash) {
      const next = hash === '#slots' ? slots : null;
      if (active === next) return;
      active = next;
      if (active) load(active);
    },
  });
})();
