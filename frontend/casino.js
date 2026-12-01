'use strict';

(() => {
  const SD = window.ScrumDrop;
  const $ = id => document.getElementById(id);
  const make = (name, value) => Object.assign(document.createElement(name), { textContent: value });
  const format = new Intl.NumberFormat('ru-RU');
  const date = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const decimals = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const factor = value => '×' + decimals.format(value / 100);
  const coins = value => format.format(value) + ' ' + SD.coinWord(value);
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const symbols = {
    cherry: ['Вишня', '●'], lemon: ['Лимон', '⬭'], bell: ['Колокол', '♟'], star: ['Звезда', '★'],
    gem: ['Кристалл', '◆'], seven: ['Семёрка', '7'], wild: ['Wild', '♛'], scatter: ['Scatter', '✦'],
  };
  const emptyGrid = ['cherry', 'star', 'gem', 'seven', 'wild', 'bell', 'scatter', 'cherry', 'lemon'];
  let active = null;
  let account = null;
  let sessionVersion = 0;

  function game(code) {
    const root = $(code);
    const form = root.querySelector('form');
    return {
      code, root, form, input: form.elements.amount, submit: form.querySelector('[type=submit]'),
      result: root.querySelector('[data-result]'), error: root.querySelector('[data-error]'), balance: root.querySelector('[data-balance]'),
      reload: root.querySelector('[data-reload]'), topup: root.querySelector('[data-topup]'), presets: root.querySelector('[data-presets]'),
      historyList: root.querySelector('[data-history]'), empty: root.querySelector('[data-empty]'),
      data: null, request: null, busy: false, balanceBeforeAnimation: null,
    };
  }

  const slots = game('slots');
  const grid = $('slots-grid');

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
    const balance = game.balanceBeforeAnimation ?? SD.user?.balance ?? 0;
    game.balance.textContent = SD.user ? coins(balance) : '—';
    const canBet = data?.isActive && balance >= data.minBet;
    game.submit.disabled = game.busy || (!game.request && !canBet);
    game.input.disabled = game.busy || Boolean(game.request) || !canBet;
    game.topup.hidden = !data?.isActive || balance >= data.minBet || game.busy || Boolean(game.request);
    if (data) {
      const max = Math.min(data.maxBet, balance);
      game.input.min = data.minBet;
      game.input.max = Math.max(data.minBet, max);
      const amounts = [data.minBet, 25, 50, 100, max].filter((value, i, all) => value >= data.minBet && value <= max && all.indexOf(value) === i);
      const presetKey = amounts.join(',');
      if (game.presets.dataset.key !== presetKey) {
        game.presets.dataset.key = presetKey;
        game.presets.replaceChildren(...amounts.map(amount => {
          const button = make('button', format.format(amount));
          button.type = 'button';
          button.dataset.amount = amount;
          return button;
        }));
      }
      for (const preset of game.presets.children) preset.disabled = game.input.disabled;
    }
    game.submit.textContent = game.busy ? 'Подождите…' : game.request ? 'Повторить запрос' : 'Крутить барабаны';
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
      const label = round.bonus ? 'Бонусное вращение' : 'Вращение';
      detail.append(make('strong', label), make('small', date.format(new Date(round.createdAt)) + ' · Ставка ' + coins(round.amount)));
      const payout = make('output', round.payout ? '+' + coins(round.payout) : 'Без выплаты');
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
    const icon = make('span', symbols[code][1]);
    icon.className = 'slot-symbol';
    icon.dataset.symbol = code;
    icon.setAttribute('aria-hidden', 'true');
    return icon;
  }

  function paintSlots(frame) {
    const highlighted = new Set(frame?.wins.flatMap(line => line.cells));
    grid.replaceChildren(...(frame?.grid ?? emptyGrid).map((code, index) => {
      const cell = make('div', '');
      cell.className = 'slot-cell';
      cell.classList.toggle('is-win', highlighted.has(index));
      cell.classList.toggle('is-bonus', code === 'scatter' && frame?.scatters >= (slots.data?.rules.scatterCount ?? 3));
      cell.append(symbolIcon(code), make('strong', symbols[code][0]));
      return cell;
    }));
  }

  function paintPaytable(rules) {
    $('slots-paytable').replaceChildren(...rules.symbols.filter(symbol => symbol.multiplier).map(({ code, multiplier }) => {
      const entry = make('li', '');
      entry.append(symbolIcon(code), make('span', symbols[code][0]), make('strong', factor(multiplier)));
      return entry;
    }));
    $('slots-bonus-rule').textContent = `${rules.scatterCount} или больше Scatter в любом месте открывают ${rules.bonusSpins} бесплатных вращения.`;
  }

  function finishSlots(round) {
    paintSlots(round.result.spins.at(-1));
    $('slots-mode').textContent = round.result.bonus ? 'Бонус завершён' : `${slots.data.rules.lines.length} линий`;
    const note = round.result.bonus ? `Выплата за раунд и бонус: ${coins(round.payout)}.` :
      round.payout ? `Выплата ${coins(round.payout)} · выигрышных линий: ${round.result.spins[0].wins.length}` : 'Выигрышных линий нет.';
    setResult(slots, note, round.payout ? 'win' : 'loss');
  }

  const delay = ms => new Promise(resolve => setTimeout(resolve, reducedMotion.matches ? Math.min(ms, 140) : ms));

  async function spin(stake, token) {
    slots.balanceBeforeAnimation = SD.user.balance;
    $('slots-mode').textContent = 'Вращение';
    setResult(slots, 'Барабаны вращаются…');
    grid.classList.add('is-spinning');
    const [data] = await Promise.all([SD.api('/slots/spin', { method: 'POST', body: stake }), delay(530)]);
    if (token !== sessionVersion) return;
    slots.request = null;
    SD.setBalance(data.balance);
    const { round } = data;
    grid.classList.remove('is-spinning');
    if (round.result.bonus) {
      const frames = round.result.spins;
      paintSlots(frames[0]);
      $('slots-mode').textContent = 'Scatter';
      setResult(slots, `Открыто ${frames.length - 1} бесплатных вращения!`, 'win');
      for (let i = 1; i < frames.length; i++) {
        await delay(700);
        if (token !== sessionVersion) return;
        $('slots-mode').textContent = `Бонус ${i} / ${frames.length - 1}`;
        grid.classList.add('is-spinning');
        await delay(390);
        if (token !== sessionVersion) return;
        grid.classList.remove('is-spinning');
        paintSlots(frames[i]);
        setResult(slots, frames[i].payout ? `Выплата ${coins(frames[i].payout)}` : 'Без выплаты в этом вращении.');
      }
      await delay(480);
      if (token !== sessionVersion) return;
    }
    slots.data.latest = round;
    finishSlots(round);
    addToHistory(slots, { ...round, bonus: round.result.bonus });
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

  function completeAction(game) {
    game.busy = false;
    game.balanceBeforeAnimation = null;
    controls(game);
  }

  function stakeError(game, error) {
    if (error.status && error.status < 500) game.request = null;
    if (typeof error.details?.balance === 'number') SD.setBalance(error.details.balance);
    grid.classList.remove('is-spinning');
    if (slots.data.latest) finishSlots(slots.data.latest);
    else {
      $('slots-mode').textContent = `${slots.data.rules.lines.length} линий`;
      setResult(slots, 'Выберите ставку, чтобы запустить барабаны.');
    }
    setError(game, error.message);
  }

  {
    const game = slots;
    game.presets.addEventListener('click', event => {
      const preset = event.target.closest('button[data-amount]');
      if (preset) game.input.value = preset.dataset.amount;
    });
    game.topup.addEventListener('click', () => SD.openTopUp());
    game.reload.addEventListener('click', () => load(game));
    game.form.addEventListener('submit', async event => {
      event.preventDefault();
      if (game.busy || !game.data) return;
      const token = sessionVersion;
      game.request ??= { amount: Number(game.input.value), requestId: SD.uuid() };
      game.busy = true;
      controls(game);
      setError(game);
      try {
        await spin(game.request, token);
      } catch (error) {
        if (token !== sessionVersion) return;
        stakeError(game, error);
      } finally {
        if (token === sessionVersion) completeAction(game);
      }
    });
  }

  document.addEventListener('scrumdrop:user', ({ detail }) => {
    if (account !== (detail?.id ?? null)) {
      account = detail?.id ?? null;
      sessionVersion += 1;
      slots.data = slots.request = slots.balanceBeforeAnimation = null;
      slots.busy = false;
      slots.input.value = 10;
      slots.presets.dataset.key = '';
      slots.presets.replaceChildren();
      setError(slots);
      renderHistory(slots);
      grid.classList.remove('is-spinning');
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
