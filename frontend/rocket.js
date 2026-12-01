'use strict';

(() => {
  const SD = window.ScrumDrop;
  const stakeControls = window.ScrumDropStake;
  const $ = id => document.getElementById('rocket-' + id);
  const stage = $('stage');
  const canvas = $('chart');
  const ctx = canvas.getContext('2d');
  const explosion = $('explosion');
  const form = $('bet-form');
  const amount = $('amount');
  const auto = $('auto');
  const presets = $('presets');
  const autoPresets = $('auto-presets');
  presets.innerHTML = stakeControls.buttons(true);
  const submit = $('bet-button');
  const cashout = $('cashout');
  const number = new Intl.NumberFormat('ru-RU');
  const decimal = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const factor = value => decimal.format(value / 100) + '×';
  const coins = value => number.format(value) + ' ' + SD.coinWord(value);
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  let room = null;
  let visible = false;
  let busy = false;
  let actor = null;
  let generation = 0;
  let reading = 0;
  let clockOffset = 0;
  let poll;
  let frame;
  let lastFrame = 0;
  let pending = null;
  let ownResult = null;
  let historyKey = '';
  let rosterKey = '';
  let animatedCrash = null;
  let explosionEndsAt = 0;
  const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };
  const node = (tag, value) => Object.assign(document.createElement(tag), { textContent: value });
  const autoHundredths = value => Math.round(Number(value.trim().replace(',', '.')) * 100);

  function showError(text = '') {
    setText($('error'), text);
    $('error').hidden = !text;
  }

  function renderHistory(history) {
    const key = history.map(item => item.id).join(',');
    if (historyKey === key) return;
    historyKey = key;
    $('history-empty').hidden = Boolean(history.length);
    $('history').replaceChildren(...history.map(({ multiplier }) => {
      const chip = node('li', factor(multiplier));
      chip.dataset.tier = multiplier >= 500 ? 'high' : multiplier >= 200 ? 'medium' : multiplier === 100 ? 'instant' : 'low';
      return chip;
    }));
  }

  function renderPlayers(state) {
    setText($('player-count'), number.format(state.playerCount));
    setText($('total'), coins(state.totalStaked));
    const players = state.players;
    const key = JSON.stringify(players);
    if (rosterKey === key) return;
    rosterKey = key;
    $('players-empty').hidden = Boolean(players.length);
    $('players').replaceChildren(...players.map(player => {
      const row = node('li', '');
      row.dataset.mine = player.mine;
      const identity = node('span', '');
      identity.className = 'rocket-player';
      const icon = node('b', [...player.name.trim()][0]?.toLocaleUpperCase('ru-RU') || '◇');
      icon.setAttribute('aria-hidden', 'true');
      const name = node('span', player.name + (player.mine ? ' (вы)' : ''));
      name.title = name.textContent;
      identity.append(icon, name);
      const result = node('span', player.multiplier ? factor(player.multiplier) : player.status === 'lost' ? 'Краш' : '—');
      result.dataset.status = player.status;
      if (player.multiplier) result.title = (player.automatic ? 'Автостоп · ' : '') + coins(player.payout);
      row.append(identity, node('strong', number.format(player.amount)), result);
      return row;
    }));
  }

  const serverTime = () => performance.now() + clockOffset;

  function currentPhase(now) {
    if (!room) return 'waiting';
    return room.round.phase === 'betting' && now >= room.round.launchAt ? 'flying' : room.round.phase;
  }

  function multiplierAt(now) {
    if (!room) return 100;
    const { round, rules } = room;
    const elapsed = Math.max(0, now - round.launchAt - 140);
    return round.crashMultiplier ?? Math.min(rules.maxMultiplier, Math.floor(100 * Math.exp(elapsed / rules.curveMs)));
  }

  function renderControls(now = serverTime()) {
    const phase = currentPhase(now);
    const user = SD.user;
    const bet = room?.myBet;
    const balance = user?.balance ?? 0;
    const inTime = phase === 'betting';
    const canBet = Boolean(room?.isActive && inTime && balance >= room.minBet);
    const waitingForBet = !bet && user && !canBet;
    form.hidden = Boolean(bet);
    $('cash').hidden = !bet;
    submit.disabled = busy || Boolean(waitingForBet);
    amount.disabled = busy || !user || !room?.isActive || Boolean(pending);
    auto.disabled = amount.disabled;
    if (!user) setText(submit, 'Войти, чтобы поставить');
    else if (busy) setText(submit, 'Подождите…');
    else if (!room || !room.isActive) setText(submit, 'Ставки недоступны');
    else if (!inTime) setText(submit, 'Следующий раунд');
    else if (balance < room.minBet) setText(submit, 'Недостаточно монет');
    else setText(submit, pending ? 'Повторить запрос' : 'Поставить');

    if (room && user) {
      const max = Math.min(room.maxBet, balance);
      amount.min = room.minBet;
      amount.max = Math.max(room.minBet, max);
    }
    for (const preset of presets.children) preset.disabled = amount.disabled || balance < room.minBet;
    const target = autoHundredths(auto.value);
    for (const preset of autoPresets.children) {
      preset.disabled = auto.disabled;
      const selected = String(target === autoHundredths(preset.dataset.auto));
      if (preset.getAttribute('aria-pressed') !== selected) preset.setAttribute('aria-pressed', selected);
    }

    if (bet) {
      const live = bet.status === 'pending' && phase === 'flying';
      cashout.disabled = !live || busy;
      setText(cashout, bet.status === 'won' ? 'Монеты получены' : bet.status === 'lost' ? 'Раунд завершён' : live ? 'Забрать монеты' : 'Ожидание взлёта');
      setText($('bet-label'), bet.status === 'won' ? 'Выплата' : live ? 'Текущая выплата' : 'Ваша ставка');
      const total = bet.status === 'won' ? bet.payout : live ? Math.floor(bet.amount * multiplierAt(now) / 100) : bet.amount;
      setText($('payout'), coins(total));
      $('auto-label').hidden = !bet.autoMultiplier;
      if (bet.autoMultiplier) setText($('auto-label'), 'Автостоп ' + factor(bet.autoMultiplier));
    }

    const outcome = bet?.status === 'won' || bet?.status === 'lost' ? bet : ownResult;
    const note = $('note');
    note.dataset.tone = outcome?.status === 'won' ? 'win' : outcome?.status === 'lost' ? 'loss' : '';
    if (bet?.status === 'pending') {
      note.dataset.tone = '';
      setText(note, phase === 'betting' ? 'Ставка принята.' : 'Можно забрать монеты до краша.');
    } else if (outcome?.status === 'won') {
      setText(note, (outcome.automatic ? 'Автостоп сработал' : 'Монеты забраны') + ' при ' + factor(outcome.multiplier) + ' · ' + coins(outcome.payout));
    } else if (outcome?.status === 'lost') setText(note, 'Последняя ставка сгорела.');
    else setText(note, '');
  }

  function acceptState(state, sentAt) {
    const received = performance.now();
    clockOffset = state.serverNow + (received - sentAt) / 2 - received;
    room = state;
    if (pending && (pending.roundId !== state.round.id || state.myBet)) pending = null;
    if (state.myBet && state.myBet.status !== 'pending') ownResult = state.myBet;
    if (state.balance !== null) SD.setBalance(state.balance);
    renderHistory(state.history);
    renderPlayers(state);
    renderControls();
  }

  async function sync() {
    clearTimeout(poll);
    if (!visible || busy) return;
    const token = generation;
    const read = ++reading;
    const sentAt = performance.now();
    try {
      const state = await SD.api('/rocket');
      if (token !== generation || read !== reading) return;
      if ($('error').dataset.connection === 'true') showError();
      $('error').dataset.connection = 'false';
      acceptState(state, sentAt);
    } catch (error) {
      if (token !== generation || read !== reading) return;
      $('error').dataset.connection = 'true';
      showError(error.message);
    } finally {
      if (visible && token === generation && read === reading) poll = setTimeout(sync, room?.round.phase === 'flying' ? 290 : 480);
    }
  }

  async function action(path, body) {
    const token = generation;
    const userId = SD.user?.id;
    busy = true;
    reading += 1;
    clearTimeout(poll);
    $('error').dataset.connection = 'false';
    showError();
    renderControls();
    try {
      const response = await SD.api('/rocket/' + path, { method: 'POST', body });
      if (SD.user?.id !== userId) return;
      SD.setBalance(response.balance);
      if (token !== generation) return;
      pending = null;
      if (room?.round.id === body.roundId) {
        room.myBet = { ...response.bet, autoMultiplier: path === 'bet' ? body.autoMultiplier : room.myBet?.autoMultiplier };
      }
      if (response.bet.status !== 'pending') ownResult = response.bet;
    } catch (error) {
      if (token !== generation) return;
      if (error.status && error.status < 500) pending = null;
      showError(error.message);
    } finally {
      if (token === generation) {
        busy = false;
        renderControls();
        void sync();
      }
    }
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!SD.user) return SD.openLogin('#rocket');
    if (!room || busy || currentPhase(serverTime()) !== 'betting') return;
    const stake = Number(amount.value);
    if (!pending && (!Number.isSafeInteger(stake) || stake < room.minBet || stake > Math.min(room.maxBet, SD.user.balance))) {
      showError(`Укажите целую ставку от ${room.minBet} до ${Math.min(room.maxBet, SD.user.balance)} монет.`);
      return;
    }
    if (!pending) {
      const raw = auto.value.trim();
      const target = autoHundredths(raw);
      if (raw && (!/^\d{1,2}(?:[.,]\d{1,2})?$/.test(raw) || target < 101 || target >= room.rules.maxMultiplier)) {
        showError(`Укажите автостоп от 1,01× до ${factor(room.rules.maxMultiplier - 1)}.`);
        auto.focus();
        return;
      }
      pending = { amount: stake, roundId: room.round.id, requestId: SD.uuid(), ...(raw ? { autoMultiplier: target } : {}) };
    }
    void action('bet', pending);
  });
  cashout.addEventListener('click', () => {
    if (!busy && room?.myBet?.status === 'pending' && currentPhase(serverTime()) === 'flying') {
      void action('cashout', { roundId: room.round.id });
    }
  });
  presets.addEventListener('click', event => {
    const button = event.target.closest('button[data-stake]');
    if (button) amount.value = stakeControls.adjust(amount.valueAsNumber, button.dataset.stake, Number(amount.min), Number(amount.max));
  });
  autoPresets.addEventListener('click', event => {
    const button = event.target.closest('button[data-auto]');
    if (!button) return;
    auto.value = button.getAttribute('aria-pressed') === 'true' ? '' : button.dataset.auto;
    renderControls();
  });

  const shipPixels = [
    '......vvv......', '.....vwwwv.....', '.....vwwwv.....', '....vwwwwwv....',
    '....vwgkgwv....', '....vwgkgwv....', '...vwwgkgwwv...', '...vwwwwwwwv...',
    '...vwwwwwwwv...', '..vvpppppppvv..', '..vpvpppppvpv..', '.vv.vpppppv.vv.',
    '.v..vvvvvvv..v.', '.....kvvvk.....', '......ggg......', '......glg......', '.......l.......',
  ];
  const ink = { v: '#8f61d3', w: '#f0d7ff', p: '#b487f0', g: '#a1ea61', k: '#292044', l: '#e1ffbf' };

  function drawShip(x, y, size, angle, thrust) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    const cell = size / shipPixels.length;
    ctx.shadowColor = thrust ? '#a1ea61' : '#c08aff';
    ctx.shadowBlur = 12;
    for (let row = 0; row < shipPixels.length - (thrust ? 0 : 3); row++) {
      for (let col = 0; col < shipPixels[row].length; col++) {
        const color = ink[shipPixels[row][col]];
        if (!color) continue;
        ctx.fillStyle = color;
        ctx.fillRect(Math.round((col - 7) * cell), Math.round((row - 8) * cell), Math.ceil(cell), Math.ceil(cell));
      }
    }
    ctx.restore();
  }

  function drawBackdrop(w, h, now) {
    const time = motion.matches ? 0 : now / 2600;
    const step = w > 720 ? 7 : 6;
    for (let col = 0; col <= w / step; col++) {
      const x = col * step;
      const fraction = x / w;
      const center = h * (.57 + .21 * Math.sin(fraction * 7.7 - 2 + time * .24));
      for (let row = -7; row <= 7; row++) {
        const intensity = Math.round((1 - Math.abs(row) / 8) * (18 + 45 * Math.sin(fraction * Math.PI)));
        const alpha = intensity.toString(16).padStart(2, '0');
        ctx.fillStyle = row === 0 ? '#a1ea61' + alpha : '#a167ff' + alpha;
        ctx.fillRect(x, center + row * 6 + Math.sin(col * .09 + row * .4) * row * 1.9, 1.7, 1.7);
      }
    }
    ctx.fillStyle = '#d5a5ff63';
    for (let i = 0; i < 24; i++) ctx.fillRect(((i * 43.1 + 17) % 307) / 307 * w, ((i * 71.9 + 12) % 233) / 233 * (h - 12), i % 5 ? 1 : 2, 1);
  }

  function drawLaunch(w, h, progress) {
    const x = w / 2;
    const y = h * .33;
    const r = Math.min(51, h * .17);
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#61458465';
    ctx.beginPath();
    ctx.arc(x, y, r + 8, 0, Math.PI * 2);
    ctx.stroke();
    ctx.lineWidth = 5;
    ctx.strokeStyle = '#291b3f';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.stroke();
    if (progress > 0) {
      ctx.strokeStyle = '#b477ff';
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(x, y, r, -Math.PI / 2, -Math.PI / 2 + progress * Math.PI * 2);
      ctx.stroke();
    }
    drawShip(x, y + 3, r * 1.21, Math.PI / 7, false);
  }

  function showExplosion(round, x, y) {
    if (!motion.matches && animatedCrash !== round.id && round.nextAt - serverTime() > 900) {
      animatedCrash = round.id;
      explosionEndsAt = performance.now() + 600;
      // Explosion Animation, den_yes (CC0): https://opengameart.org/content/explosion-animation-1
      explosion.src = 'assets/rocket-explosion.gif?round=' + round.id;
    }
    const playing = !motion.matches && animatedCrash === round.id && performance.now() < explosionEndsAt;
    explosion.hidden = !playing;
    if (!playing) return false;
    explosion.style.left = x + 'px';
    explosion.style.top = y + 'px';
    return explosion.complete && explosion.naturalWidth > 0;
  }

  function drawFlight(w, h, elapsed, factorValue, crashed) {
    const left = 34, right = w - 35, base = h - 28, top = h * .30;
    const horizon = Math.max(6800, elapsed * 1.16);
    const max = Math.max(190, factorValue * 1.16);
    const curve = room.rules.curveMs;
    const x = time => left + (right - left) * time / horizon;
    const y = time => base - (base - top) * (Math.min(factorValue, 100 * Math.exp(time / curve)) - 100) / (max - 100);
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#8d64ad25';
    for (let i = 0; i <= 4; i++) {
      const px = left + (right - left) * (i / 4);
      const py = top + (base - top) * (i / 4);
      ctx.beginPath();
      ctx.moveTo(left, py); ctx.lineTo(right, py);
      ctx.moveTo(px, top); ctx.lineTo(px, base);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(left, base);
    for (let i = 1; i <= 40; i++) ctx.lineTo(x(elapsed * i / 40), y(elapsed * i / 40));
    const glow = crashed ? '#ee7dad' : '#bd8bff';
    ctx.strokeStyle = glow;
    ctx.lineWidth = 3;
    ctx.shadowColor = glow;
    ctx.shadowBlur = 14;
    ctx.stroke();
    ctx.shadowBlur = 0;
    if (!crashed) drawShip(x(elapsed), y(elapsed), Math.min(50, h / 6), Math.PI / 3, true);
    else if (!showExplosion(room.round, x(elapsed), y(elapsed))) {
      ctx.fillStyle = glow;
      for (let i = 0; i < 8; i++) {
        const angle = i * Math.PI / 4;
        ctx.fillRect(x(elapsed) + Math.cos(angle) * 11 - 2, y(elapsed) + Math.sin(angle) * 11 - 2, 4, 4);
      }
    }
  }

  function paint(time) {
    const now = serverTime();
    const phase = currentPhase(now);
    const { round, rules } = room ?? {};
    const multiplier = multiplierAt(now);
    stage.dataset.phase = phase;
    if (phase !== 'crashed') explosion.hidden = true;
    const labels = { waiting: 'Подключение', betting: 'Приём ставок', flying: 'В полёте', crashed: 'Краш' };
    setText($('phase'), labels[phase]);
    setText($('caption'), phase === 'betting' ? 'Заправляем ракету' : phase === 'crashed' ? 'Краш на множителе' : phase === 'flying' ? 'Текущий множитель' : 'Подключаемся к залу');
    const left = round ? Math.max(0, round.launchAt - now) : 0;
    setText($('multiplier'), phase === 'betting' ? Math.ceil(left / 1000) + ' с' : phase === 'waiting' ? '—' : factor(multiplier));
    setText($('next'), phase === 'betting' ? 'До взлёта' : phase === 'crashed' ? 'Следующий раунд через ' + Math.max(1, Math.ceil((round.nextAt - now) / 1000)) + ' с' : '');
    renderControls(now);

    if (!ctx || !canvas.clientWidth || !canvas.clientHeight) return;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    const ratio = Math.min(devicePixelRatio || 1, 2);
    const width = Math.round(w * ratio), height = Math.round(h * ratio);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, w, h);
    drawBackdrop(w, h, time);
    if (phase === 'betting' || phase === 'waiting') drawLaunch(w, h, rules ? Math.max(0, Math.min(1, 1 - left / rules.betWindowMs)) : 0);
    else {
      const elapsed = phase === 'crashed' ? rules.curveMs * Math.log(multiplier / 100) : Math.max(0, now - round.launchAt - 140);
      drawFlight(w, h, elapsed, multiplier, phase === 'crashed');
    }
  }

  function animate(time) {
    if (!visible) return;
    if (time - lastFrame >= (motion.matches ? 125 : 48)) {
      lastFrame = time;
      paint(time);
    }
    frame = requestAnimationFrame(animate);
  }

  document.addEventListener('scrumdrop:user', ({ detail }) => {
    if ((detail?.id ?? null) !== actor) {
      actor = detail?.id ?? null;
      generation += 1;
      pending = ownResult = null;
      busy = false;
      if (room) {
        room.myBet = null;
        room.players = room.players.map(player => ({ ...player, mine: false }));
        renderPlayers(room);
      }
      if (visible) void sync();
    }
    if (visible) renderControls();
  });

  window.ScrumDropRocket = Object.freeze({
    route(hash) {
      const next = hash === '#rocket';
      if (visible === next) return;
      generation += 1;
      visible = next;
      clearTimeout(poll);
      cancelAnimationFrame(frame);
      busy = false;
      if (visible) {
        paint(performance.now());
        frame = requestAnimationFrame(animate);
        void sync();
      }
    },
  });
})();
