'use strict';
// Покер «Техасский холдем» против ботов — раздел #poker.
// Вся игра идёт на сервере (/api/poker): колода и карты ботов в браузер не приходят.
// Фишки за столом — те же монеты, что на балансе: бай-ин списывается при посадке
// и возвращается, когда игрок встаёт из-за стола. Общие функции — из cases.js (window.ScrumDrop).
(() => {
  const SD = window.ScrumDrop;
  const stakeControls = window.ScrumDropStake;
  const section = document.getElementById('poker');
  const root = document.getElementById('poker-app');
  const toast = document.getElementById('poker-toast');
  const announcer = document.getElementById('poker-status');

  const api = {
    config: () => SD.api('/poker/config'),
    state: () => SD.api('/poker/state'),
    sit: body => SD.api('/poker/sit', { method: 'POST', body }),
    act: action => SD.api('/poker/action', { method: 'POST', body: action }),
    nextHand: () => SD.api('/poker/next-hand', { method: 'POST' }),
    leave: () => SD.api('/poker/leave', { method: 'POST' }),
    history: () => SD.api('/poker/history?limit=12').then(data => data.hands),
  };

  // Комнаты — общие столы для нескольких игроков (/api/poker/rooms).
  const roomPath = (id, tail = '') => '/poker/rooms/' + encodeURIComponent(id) + tail;
  const roomApi = {
    list: () => SD.api('/poker/rooms'),
    create: body => SD.api('/poker/rooms', { method: 'POST', body }),
    get: (id, since) => SD.api(roomPath(id, since == null ? '' : '?since=' + since)),
    join: (id, body) => SD.api(roomPath(id, '/join'), { method: 'POST', body }),
    act: (id, action) => SD.api(roomPath(id, '/action'), { method: 'POST', body: action }),
    leave: id => SD.api(roomPath(id, '/leave'), { method: 'POST' }),
    away: (id, away) => SD.api(roomPath(id, '/away'), { method: 'POST', body: { away } }),
    addSeat: id => SD.api(roomPath(id, '/seats'), { method: 'POST' }),
    addBot: (id, seat) => SD.api(roomPath(id, '/bots'), { method: 'POST', body: seat == null ? {} : { seat } }),
    removeBot: (id, seat) => SD.api(roomPath(id, '/bots/' + seat), { method: 'DELETE' }),
  };

  // Какая вкладка лобби открыта — «Против ботов» или «Комнаты» — запоминаем в браузере.
  const TAB_KEY = 'scrumdrop-poker-tab';
  const savedTab = () => {
    try { return localStorage.getItem(TAB_KEY) === 'rooms' ? 'rooms' : 'solo'; } catch { return 'solo'; }
  };

  // ---------------------------------------------------------------------------
  // Состояние
  // ---------------------------------------------------------------------------
  const freshStore = () => ({
    config: null,
    balance: 0,
    history: [],
    session: null,
    view: null,
    closed: null,
    busy: false,       // идёт запрос или анимация ходов ботов — кнопки заблокированы
    raiseTo: 0,
    raiseKey: '',
    confirmLeave: false,
    notice: '',
    fatal: '',
    form: { buyIn: 0, bots: 3 },
    lobbyTab: savedTab(),
    rooms: null,       // ответ GET /poker/rooms: список комнат, правила, где сидит игрок
    room: null,        // открытая комната (стол на нескольких игроков)
    clockOffset: 0,    // часы сервера − часы браузера, мс: по ним идут таймеры хода
    roomForm: { name: '', seats: 6, bots: 2 },
  });
  const store = freshStore();
  let shown = { handNo: -1, board: 0 };  // что уже показано — анимируем только новые карты
  let pendingSit = null;                  // { buyIn, bots, requestId } — тот же requestId при повторе после сбоя сети
  let pendingCreate = null;               // { key, requestId } — создание комнаты
  let pendingJoin = null;                 // { key, requestId } — посадка в комнату
  let pollTimer = 0;                      // опрос открытой комнаты
  let polling = false;
  let lobbyTimer = 0;                     // обновление списка комнат
  let epoch = 0;                          // меняется при выходе из аккаунта: старые ответы игнорируются
  let focusKey = null;                    // какой элемент вернуть в фокус после перерисовки
  let requestedFocus = null;              // куда поставить фокус при следующей перерисовке

  // Подсказка по комбинациям: открыта или свёрнута — запоминаем в браузере игрока.
  const COMBOS_KEY = 'scrumdrop-poker-combos';
  const combosOpen = (() => {
    try {
      const saved = localStorage.getItem(COMBOS_KEY);
      if (saved === 'open' || saved === 'closed') return saved === 'open';
    } catch {}
    return matchMedia('(min-width: 1051px)').matches; // на узком экране панель уходит под стол — там сначала свёрнута
  })();

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  // ---------------------------------------------------------------------------
  // Разметка
  // ---------------------------------------------------------------------------
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const fmt = n => Number(n).toLocaleString('ru-RU');
  /** Число со знаком: +12, −6, 0 (настоящий минус, как в истории кейсов). */
  const signed = n => (n > 0 ? '+' + fmt(n) : n < 0 ? '−' + fmt(-n) : '0');
  const SUIT = { s: '♠', h: '♥', d: '♦', c: '♣' };
  const SUIT_NAME = { s: 'пик', h: 'червей', d: 'бубен', c: 'треф' };
  const RANK_NAME = { T: '10', J: 'валет', Q: 'дама', K: 'король', A: 'туз' };
  const rankText = card => (card[0] === 'T' ? '10' : card[0]);
  const isRed = card => card[1] === 'h' || card[1] === 'd';
  const cardName = card => (RANK_NAME[card[0]] || card[0]) + ' ' + SUIT_NAME[card[1]];

  /** Карта. o: { size: 'sm'|'md'|'lg', hl, dim, deal: задержка анимации в мс или null }. */
  function cardHtml(card, o = {}) {
    const cls = ['card', o.size || 'md'];
    const delay = o.deal != null ? ` data-d="${o.deal}"` : '';
    if (o.deal != null) cls.push('deal');
    if (o.dim) cls.push('dim');
    if (!card) return `<div class="${cls.join(' ')} back" role="img" aria-label="Карта рубашкой вверх"${delay}></div>`;
    if (isRed(card)) cls.push('red');
    if (o.hl) cls.push('hl');
    const suit = SUIT[card[1]];
    return `<div class="${cls.join(' ')}" role="img" aria-label="${cardName(card)}"${delay}>` +
      `<span class="corner" aria-hidden="true">${rankText(card)}<i>${suit}</i></span><span class="pip" aria-hidden="true">${suit}</span></div>`;
  }

  /** Карты строкой — для таблицы истории. */
  function miniCards(cards) {
    if (!cards.length) return '<span class="muted">—</span>';
    return cards.map(c => `<span class="mini${isRed(c) ? ' red' : ''}" role="img" aria-label="${cardName(c)}">${rankText(c)}${SUIT[c[1]]}</span>`).join('');
  }

  // ---------- Лобби ----------
  function lobbyHtml() {
    if (store.lobbyTab === 'rooms') return roomsLobbyHtml();
    const cfg = store.config;
    const form = store.form;
    const bb = cfg.bigBlind;

    let blocker = '';
    if (!cfg.isActive) {
      blocker = '<p class="blocker">Покер временно отключён администратором.</p>';
    } else if (store.balance < cfg.minBuyIn) {
      blocker = `<p class="blocker">Чтобы сесть за стол, нужно хотя бы ${SD.coins(cfg.minBuyIn)}, а на балансе ${SD.coins(store.balance)}.</p>`;
    }

    const botButtons = Array.from({ length: cfg.maxBots }, (_, i) => i + 1).map(n =>
      `<label class="seg-item${n === form.bots ? ' on' : ''}"><input type="radio" name="bots" value="${n}"${n === form.bots ? ' checked' : ''}>${n}</label>`).join('');
    const opponents = cfg.bots.slice(0, form.bots).map(b => `<span class="opp"><b>${esc(b.name)}</b> ${esc(b.style)}</span>`).join('');

    const sitForm = `<form class="sit-form">
      ${buyInFieldHtml()}
      <fieldset class="field">
        <legend>Соперники</legend>
        <div class="seg">${botButtons}</div>
        <div class="opps">${opponents}</div>
      </fieldset>
      <button class="casino-button" type="submit" name="sit"${store.busy ? ' disabled' : ''}>Сесть за стол</button>
    </form>`;

    return `
    <div class="lobby">
      ${tabsHtml()}
      ${store.notice ? `<p class="pk-notice" role="status">${esc(store.notice)}</p>` : ''}
      <div class="panel lobby-hero game-scene">
        <div class="hero-text">
          <h2>Стол No-Limit</h2>
          <p class="lead">Блайнды ${cfg.smallBlind}/${bb}. Выберите бай-ин и количество соперников. Когда вы встанете из-за стола, оставшиеся фишки вернутся на баланс.</p>
        </div>
        ${blocker || sitForm}
      </div>
      <div class="panel">
        <h2>Последние раздачи</h2>
        ${historyHtml(store.history)}
      </div>
    </div>`;
  }

  /** Бай-ин: число, ползунок и быстрые кнопки. Один на экране — в лобби, в форме комнаты или для посадки в комнату. */
  function buyInFieldHtml() {
    const cfg = store.config;
    const maxBuy = Math.min(cfg.maxBuyIn, store.balance);
    const v = store.form.buyIn;
    return `<div class="game-widget field">
        <label for="pk-buyin-num">Бай-ин</label>
        <div class="casino-input"><input type="number" id="pk-buyin-num" name="buyInNum" min="${cfg.minBuyIn}" max="${maxBuy}" step="1" value="${v}" inputmode="numeric"><span>монет</span></div>
        <label class="sr-only" for="pk-buyin">Ползунок бай-ина</label>
        <input type="range" id="pk-buyin" name="buyIn" min="${cfg.minBuyIn}" max="${maxBuy}" step="1" value="${v}" aria-describedby="pk-buyin-hint">
        <div class="casino-presets" aria-label="Изменение бай-ина">${stakeControls.buttons(store.busy)}</div>
        <div class="hint" id="pk-buyin-hint">${buyInHint(v)}</div>
      </div>`;
  }

  function buyInHint(value) {
    const cfg = store.config;
    return `От ${fmt(cfg.minBuyIn)} до ${fmt(cfg.maxBuyIn)} монет · это ${Math.round(value / cfg.bigBlind)} больших блайндов`;
  }

  function historyHtml(items) {
    if (!items.length) return '<p class="muted">Вы ещё не играли. Садитесь за стол!</p>';
    const date = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    const rows = items.map(h => {
      const profit = h.won - h.invested;
      const cls = profit > 0 ? 'plus' : profit < 0 ? 'minus' : '';
      return `<tr>
        <td class="muted">${date.format(new Date(h.createdAt))}</td>
        <td>${miniCards(h.holeCards)}</td>
        <td>${miniCards(h.board)}</td>
        <td>${fmt(h.pot)}</td>
        <td class="${cls}">${signed(profit)}</td>
        <td class="summary">${esc(h.summary)}</td>
      </tr>`;
    }).join('');
    return `<div class="table-scroll"><table class="history">
      <thead><tr><th>Когда</th><th>Карты</th><th>Борд</th><th>Банк</th><th>Итог</th><th>Результат</th></tr></thead>
      <tbody>${rows}</tbody></table></div>`;
  }

  // ---------- Стол ----------
  function actionBadge(a) {
    const map = {
      fold: ['Фолд', 'fold'],
      check: ['Чек', 'calm'],
      call: ['Колл ' + fmt(a.amount), 'calm'],
      bet: ['Бет ' + fmt(a.amount), 'aggr'],
      raise: ['Рейз до ' + fmt(a.amount), 'aggr'],
      allin: ['Олл-ин ' + fmt(a.amount), 'allin'],
      sb: ['МБ ' + fmt(a.amount), 'blind'],
      bb: ['ББ ' + fmt(a.amount), 'blind'],
    };
    const [text, tone] = map[a.kind];
    return `<div class="badge ${tone}">${text}</div>`;
  }

  /** Место на овальном столе: игрок всегда внизу, остальные — по часовой стрелке. Координаты в %. */
  function seatPos(rel, n) {
    const a = ((90 + (rel * 360) / n) * Math.PI) / 180;
    const r = v => Math.round(v * 100) / 100;
    return { x: r(50 + 47 * Math.cos(a)), y: r(50 + 46 * Math.sin(a)), bx: r(50 + 30 * Math.cos(a)), by: r(50 + 27 * Math.sin(a)) };
  }

  /** extra (для комнат): cls — классы места, box — разметка внутри плашки, after — под плашкой (таймер). */
  function seatHtml(s, rel, ctx, highlight, winner, extra = {}) {
    const n = ctx.view.seats.length;
    const p = seatPos(rel, n);
    const cls = ['seat', ...(extra.cls || [])];
    if (s.isYou) cls.push('you');
    if (s.isTurn) cls.push('turn');
    if (s.folded) cls.push('folded');
    if (winner) cls.push('winner');
    if (p.y < 30) cls.push('top');
    const cards = s.cards.map((c, i) => cardHtml(c, {
      size: s.isYou ? 'lg' : 'sm',
      hl: c != null && highlight.has(c),
      deal: ctx.dealHole ? (i * n + rel) * 90 : null,
      dim: s.isYou && s.folded,
    })).join('');
    const finished = ctx.view.stage === 'finished';
    const stack = s.allIn && !finished ? 'Олл-ин' : fmt(s.stack);
    return `
    <div class="${cls.join(' ')}" data-pos="${p.x},${p.y}">
      ${winner && s.won > 0 ? `<div class="won">+${fmt(s.won)}</div>` : ''}
      <div class="seat-cards">${cards}</div>
      <div class="seat-box">
        ${s.isDealer ? '<span class="dealer" title="Дилер" aria-label="Дилер">D</span>' : ''}
        <div class="seat-name">${esc(s.name)}${s.isYou ? ' <small>(вы)</small>' : ''}</div>
        <div class="seat-stack">${stack}</div>
        ${s.style ? `<div class="seat-style">${esc(s.style)}</div>` : ''}
        ${s.lastAction && !finished ? actionBadge(s.lastAction) : ''}
        ${extra.box || ''}
      </div>
      ${extra.after || ''}
      ${s.handName && !s.folded ? `<div class="hand-name">${esc(s.handName)}</div>` : ''}
    </div>
    ${s.bet > 0 ? `<div class="bet" data-pos="${p.bx},${p.by}"><i class="chip" aria-hidden="true"></i>${fmt(s.bet)}</div>` : ''}`;
  }

  function raiseLabel(view, amount, legal) {
    if (amount >= legal.maxRaiseTo) return 'Олл-ин ' + fmt(amount);
    return (view.currentBet === 0 ? 'Бет ' : 'Рейз до ') + fmt(amount);
  }

  /** Готовые размеры ставки: минимум, ½ банка, банк, олл-ин (рейз «до»). */
  function raisePresets(view, legal) {
    const clampTo = v => Math.max(legal.minRaiseTo, Math.min(legal.maxRaiseTo, Math.round(v)));
    const afterCall = view.totalPot + legal.callAmount;
    const presets = [
      { label: 'Мин', to: legal.minRaiseTo },
      { label: '½ банка', to: clampTo(view.currentBet + afterCall / 2) },
      { label: 'Банк', to: clampTo(view.currentBet + afterCall) },
      { label: 'Олл-ин', to: legal.maxRaiseTo },
    ];
    return presets.filter((p, i) => i === 0 || p.to !== presets[i - 1].to);
  }

  function controlsHtml(ctx) {
    const { view, busy, closed } = ctx;
    const you = view.seats.find(s => s.isYou);
    if (closed?.reason === 'bust') {
      return `<div class="ctrl-msg">Фишки закончились — игра за этим столом завершена.</div>
        <button type="button" class="btn primary big" data-action="to-lobby">В лобби</button>`;
    }
    if (view.stage === 'finished') {
      return `<button type="button" class="btn primary big" data-action="next"${busy ? ' disabled' : ''}>Следующая раздача <kbd>Enter</kbd></button>`;
    }
    const L = view.legal;
    if (!L || busy) {
      return `<div class="ctrl-msg wait">${you.folded ? 'Вы сбросили карты, соперники доигрывают' : 'Соперники думают'}<span class="dots" aria-hidden="true"></span></div>`;
    }
    const callBtn = L.canCheck
      ? '<button type="button" class="btn calm" data-action="check">Чек <kbd>C</kbd></button>'
      : `<button type="button" class="btn calm" data-action="call">${L.callAmount >= you.stack ? 'Олл-ин' : 'Колл'} ${fmt(L.callAmount)} <kbd>C</kbd></button>`;
    let raise = '';
    if (L.canRaise) {
      const presets = raisePresets(view, L).map(p => `<button type="button" class="chip-btn" data-action="preset" data-to="${p.to}">${p.label}</button>`).join('');
      raise = `
        <div class="raise game-widget">
          <div class="raise-row">
            <label class="sr-only" for="pk-raise">Сумма ставки</label>
            <input type="range" id="pk-raise" name="raise" min="${L.minRaiseTo}" max="${L.maxRaiseTo}" step="1" value="${ctx.raiseTo}">
            <label class="sr-only" for="pk-raise-num">Сумма ставки числом</label>
            <div class="casino-input"><input type="number" id="pk-raise-num" name="raiseNum" min="${L.minRaiseTo}" max="${L.maxRaiseTo}" value="${ctx.raiseTo}" inputmode="numeric"></div>
          </div>
          <div class="casino-presets" aria-label="Изменение суммы рейза">${stakeControls.buttons()}</div>
          <div class="presets" aria-label="Ставки от банка">${presets}</div>
        </div>
        <button type="button" class="btn aggr" data-action="raise">${raiseLabel(view, ctx.raiseTo, L)} <kbd>R</kbd></button>`;
    }
    return `<button type="button" class="btn fold" data-action="fold">Фолд <kbd>F</kbd></button>${callBtn}${raise}`;
  }

  function resultHtml(view, seatName) {
    const r = view.result;
    if (!r || view.stage !== 'finished') return '';
    const pots = r.pots.length > 1
      ? `<ul class="pots">${r.pots.map((p, i) => `<li>${i === 0 ? 'Основной банк' : 'Побочный банк ' + i} ${fmt(p.amount)} — ${p.winners.map(w => esc(seatName(w))).join(', ')}${p.handName ? ` (${esc(p.handName)})` : ''}</li>`).join('')}</ul>`
      : '';
    return `<div class="result">${esc(r.summary)}${pots}</div>`;
  }

  function tableHtml(ctx) {
    const { view, session } = ctx;
    const n = view.seats.length;
    const youIdx = view.seats.findIndex(s => s.isYou);
    const you = view.seats[youIdx];
    const r = view.result;

    // Победители банка и их лучшие 5 карт подсвечиваются.
    const winners = new Set(r && view.stage === 'finished' ? r.pots.flatMap(p => p.winners) : []);
    const highlight = new Set();
    if (r?.showdown) for (const id of r.pots[0]?.winners || []) (r.bestCards[id] || []).forEach(c => highlight.add(c));
    const seatName = id => {
      const s = view.seats.find(x => x.id === id);
      return s ? (s.isYou ? 'Вы' : s.name) : id;
    };

    const seats = view.seats.map((s, i) => seatHtml(s, (i - youIdx + n) % n, ctx, highlight, winners.has(s.id))).join('');
    const board = Array.from({ length: 5 }, (_, i) => {
      const c = view.board[i];
      if (!c) return '<div class="card md slot" aria-hidden="true"></div>';
      const fresh = i >= ctx.boardFrom;
      return cardHtml(c, { size: 'md', hl: highlight.has(c), deal: fresh ? (i - ctx.boardFrom) * 220 : null });
    }).join('');

    const inHand = view.stage !== 'finished' && !you.folded;
    const leave = ctx.confirmLeave
      ? `<div class="leave-confirm" role="group" aria-label="Встать из-за стола?">Карты будут сброшены, поставленное останется в банке.
           <button type="button" class="btn small danger" data-action="leave-yes">Встать</button>
           <button type="button" class="btn small ghost" data-action="leave-no">Остаться</button></div>`
      : `<button type="button" class="btn small ghost" data-action="leave"${ctx.busy || ctx.closed ? ' disabled' : ''}${inHand ? ' data-confirm="1"' : ''}>Встать из-за стола</button>`;

    const st = session.stats;
    return `
    <div class="table-screen">
      <div class="table-col game-scene">
        <div class="table-bar">
          <div class="tb-info">
            <b>Раздача #${view.handNo}</b>
            <span>Блайнды ${view.smallBlind}/${view.bigBlind}</span>
            <span>Бай-ин ${fmt(session.buyIn)}</span>
            <span>Раздач ${st.handsPlayed} · в плюс ${st.handsWon}</span>
          </div>
          ${leave}
        </div>
        <div class="table-wrap">
          <div class="rail"><div class="felt">
            <div class="center">
              ${resultHtml(view, seatName) || `<div class="pot">Банк <b>${fmt(view.totalPot)}</b></div>`}
              <div class="board" role="group" aria-label="Общие карты">${board}</div>
            </div>
            ${seats}
          </div></div>
        </div>
        <div class="controls game-dock">${controlsHtml(ctx)}</div>
      </div>
      <aside class="side-col">
        <section class="log-col" aria-label="Ход раздачи">
          <h3>Ход раздачи</h3>
          <ol class="log">${view.log.map(l => `<li>${esc(l)}</li>`).join('')}</ol>
        </section>
        <div data-slot="combos"></div>
      </aside>
    </div>`;
  }

  // ---------- Комнаты: лобби ----------
  function plural(n, one, few, many) {
    const m10 = n % 10, m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return one;
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
    return many;
  }

  function tabsHtml() {
    const count = store.rooms?.rooms.length || 0;
    const item = (key, label) =>
      `<button type="button" class="pk-tab" data-action="tab" data-tab="${key}" aria-pressed="${store.lobbyTab === key}">${label}</button>`;
    return `<div class="pk-tabs" role="group" aria-label="Режим игры">
      ${item('solo', 'Против ботов')}${item('rooms', 'Комнаты' + (count ? ` <span class="pk-count">${count}</span>` : ''))}
    </div>`;
  }

  /** Места комнаты точками: игроки, боты, свободные. */
  function pipsHtml(r) {
    const pip = cls => `<i class="pip-seat ${cls}"></i>`;
    return pip('player').repeat(r.players) + pip('bot').repeat(r.bots) + pip('free').repeat(r.free);
  }

  function roomCardHtml(r) {
    const data = store.rooms;
    const mine = data.currentRoomId === r.id;
    const status = r.playing ? `идёт раздача #${r.handNo}` : r.players + r.bots >= 2 ? 'между раздачами' : 'ждёт игроков';
    const people = [
      `${r.players} ${plural(r.players, 'игрок', 'игрока', 'игроков')}`,
      `${r.bots} ${plural(r.bots, 'бот', 'бота', 'ботов')}`,
      r.free ? `свободно ${r.free}` : 'мест нет',
    ].join(' · ');
    const label = mine ? 'Вернуться за стол' : r.free && !data.currentRoomId ? 'Открыть' : 'Смотреть';
    return `<li class="room-card${mine ? ' mine' : ''}">
      <div class="room-main">
        <b class="room-name">${esc(r.name)}</b>
        <span class="room-meta">${esc(status)}${r.owner ? ` · владелец ${esc(r.owner)}` : ''}</span>
        <span class="room-people"><span class="pips" aria-hidden="true">${pipsHtml(r)}</span>${people}</span>
        ${r.names.length ? `<span class="opps">${r.names.map(n => `<span class="opp"><b>${esc(n)}</b></span>`).join('')}</span>` : ''}
      </div>
      <button type="button" class="btn small ${mine ? 'primary' : 'calm'}" data-action="open-room" data-room="${r.id}"
        aria-label="${esc(label)}: ${esc(r.name)}"${store.busy ? ' disabled' : ''}>${label}</button>
    </li>`;
  }

  function roomFormHtml(data) {
    const rules = data.rules;
    const f = store.roomForm;
    const seg = (name, values, current) => values.map(v =>
      `<label class="seg-item${v === current ? ' on' : ''}"><input type="radio" name="${name}" value="${v}"${v === current ? ' checked' : ''}>${v}</label>`).join('');
    const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
    const maxBots = Math.min(rules.maxBots, f.seats - 1);
    return `<form class="sit-form room-form">
      <div class="field">
        <label for="pk-room-name">Название</label>
        <input class="pk-text" id="pk-room-name" name="roomName" maxlength="40" autocomplete="off" placeholder="Стол ${esc(data.playerName)}" value="${esc(f.name)}">
      </div>
      <fieldset class="field">
        <legend>Мест за столом</legend>
        <div class="seg">${seg('roomSeats', range(rules.minSeats, rules.maxSeats), f.seats)}</div>
      </fieldset>
      <fieldset class="field">
        <legend>Ботов сразу <small class="muted">остальные места — для людей</small></legend>
        <div class="seg">${seg('roomBots', range(0, maxBots), f.bots)}</div>
      </fieldset>
      ${buyInFieldHtml()}
      <button class="casino-button" type="submit" name="create"${store.busy ? ' disabled' : ''}>Создать комнату</button>
    </form>`;
  }

  function roomsLobbyHtml() {
    const data = store.rooms;
    const notice = store.notice ? `<p class="pk-notice" role="status">${esc(store.notice)}</p>` : '';
    if (!data || !store.config) {
      return `<div class="lobby">${tabsHtml()}${notice}<p class="loading muted">Загружаем комнаты…</p></div>`;
    }
    const rules = data.rules;
    let create;
    if (!rules.isActive) create = '<p class="blocker">Покер временно отключён администратором.</p>';
    else if (data.currentRoomId) create = '<p class="blocker">Вы уже сидите за столом в одной из комнат — вернитесь к нему или встаньте, чтобы создать новую.</p>';
    else if (data.soloSeated) create = '<p class="blocker">Вы сидите за столом против ботов — сначала встаньте из-за него.</p>';
    else if (store.balance < rules.minBuyIn) create = `<p class="blocker">Чтобы сесть за стол, нужно хотя бы ${SD.coins(rules.minBuyIn)}, а на балансе ${SD.coins(store.balance)}.</p>`;
    else create = roomFormHtml(data);
    const list = data.rooms.length
      ? `<ul class="room-list">${data.rooms.map(roomCardHtml).join('')}</ul>`
      : '<p class="muted room-empty">Открытых комнат пока нет — создайте первую и позовите друзей.</p>';
    return `
    <div class="lobby">
      ${tabsHtml()}
      ${notice}
      <div class="rooms-layout">
        <section class="panel rooms-panel" aria-labelledby="pk-rooms-title">
          <div class="panel-head">
            <h2 id="pk-rooms-title">Открытые комнаты</h2>
            <button type="button" class="btn small ghost" data-action="refresh-rooms"${store.busy ? ' disabled' : ''}>Обновить</button>
          </div>
          ${list}
        </section>
        <section class="panel create-panel game-scene" aria-labelledby="pk-create-title">
          <h2 id="pk-create-title">Новая комната</h2>
          <p class="lead">Блайнды ${rules.smallBlind}/${rules.bigBlind}, на ход — ${rules.turnSeconds} секунд. Вы садитесь первым и становитесь владельцем: можно добавлять места и ботов прямо во время игры.</p>
          ${create}
        </section>
      </div>
    </div>`;
  }

  // ---------- Комнаты: стол ----------
  const timerHtml = deadline => `<div class="seat-timer" data-deadline="${deadline}" aria-hidden="true"><i></i></div>`;
  const countdownHtml = at => `<b class="turn-clock" data-countdown="${at}"></b>`;

  function emptySeatHtml(index, rel, n, room) {
    const p = seatPos(rel, n);
    const dis = store.busy ? ' disabled' : '';
    const actions = [];
    if (!room.you && !room.closed && room.rules.isActive) {
      actions.push(`<button type="button" class="btn small primary" data-action="join-seat" data-seat="${index}"${dis}>Сесть</button>`);
    }
    if (room.isOwner) {
      actions.push(`<button type="button" class="btn small ghost" data-action="add-bot" data-seat="${index}" aria-label="Посадить бота на место ${index + 1}"${dis}>+ Бот</button>`);
    }
    return `<div class="seat empty-seat${p.y < 30 ? ' top' : ''}" data-pos="${p.x},${p.y}">
      <div class="seat-box"><div class="seat-name">Свободно</div>${actions.length ? `<div class="seat-actions">${actions.join('')}</div>` : ''}</div>
    </div>`;
  }

  function roomSeatExtra(room, slot, index) {
    const extra = { cls: [], box: '', after: '' };
    const tags = [];
    if (slot.kind === 'player') {
      if (slot.isOwner) tags.push('владелец');
      if (slot.away) {
        tags.push('отошёл');
        extra.cls.push('away');
      }
    }
    if (slot.leaving) tags.push('уходит');
    if (tags.length) extra.box += `<div class="seat-tags">${tags.join(' · ')}</div>`;
    if (slot.kind === 'bot' && room.isOwner && !slot.leaving) {
      extra.box += `<button type="button" class="seat-x" data-action="remove-bot" data-seat="${index}" title="Убрать бота" aria-label="Убрать бота ${esc(slot.name)}"${store.busy ? ' disabled' : ''}>×</button>`;
    }
    if (room.turn?.seat === index && room.turn.deadline) extra.after = timerHtml(room.turn.deadline);
    return extra;
  }

  /** Что показать в нижней панели комнаты: кнопки хода, ожидание, посадку для зрителя. */
  function roomControlsHtml(room) {
    const view = room.view;
    const you = room.you;
    const dis = store.busy ? ' disabled' : '';
    if (room.closed) return '<div class="ctrl-msg">Комната закрыта.</div><button type="button" class="btn primary big" data-action="room-lobby">К списку комнат</button>';
    if (!you) {
      const free = room.seats.filter(s => s.kind === 'empty').length;
      if (!room.rules.isActive) return '<div class="ctrl-msg">Покер отключён администратором — можно только наблюдать.</div>';
      if (!free) return '<div class="ctrl-msg">Свободных мест нет — можно наблюдать за игрой.</div>';
      if (store.rooms?.currentRoomId && store.rooms.currentRoomId !== room.id) return '<div class="ctrl-msg">Вы сидите в другой комнате — сесть сюда можно, когда встанете там.</div>';
      if (store.balance < room.rules.minBuyIn) return `<div class="ctrl-msg">Чтобы сесть, нужно хотя бы ${SD.coins(room.rules.minBuyIn)}, а на балансе ${SD.coins(store.balance)}.</div>`;
      return `<form class="join-form">${buyInFieldHtml()}
        <div class="join-actions"><p class="muted">Нажмите «Сесть» на свободном месте или займите первое попавшееся.</p>
        <button class="casino-button" type="submit" name="join"${dis}>Сесть за стол</button></div></form>`;
    }
    if (you.leaving) return '<div class="ctrl-msg">Вы встанете из-за стола после этой раздачи — фишки вернутся на баланс.</div>';
    if (you.away) {
      return `<div class="ctrl-msg">Вы отошли и не получаете карты. Через 10 минут отсутствия место освободится само.</div>
        <button type="button" class="btn primary" data-action="back"${dis}>Вернуться в игру</button>`;
    }
    if (view.legal) {
      const clock = room.turn?.deadline ? `<div class="ctrl-clock">Ваш ход · ${countdownHtml(room.turn.deadline)}</div>` : '';
      return clock + controlsHtml({ view, busy: store.busy, raiseTo: store.raiseTo, closed: null });
    }
    if (view.stage !== 'finished' && room.turn) {
      const actor = room.seats[room.turn.seat];
      const mine = view.seats[you.seat];
      const who = actor?.kind === 'bot' ? `${esc(actor.name)} думает` : `Ходит ${esc(actor?.name || '')}`;
      const prefix = mine && (mine.folded || !mine.inHand) ? (mine.inHand ? 'Вы сбросили карты. ' : 'Вы в следующей раздаче. ') : '';
      return `<div class="ctrl-msg wait">${prefix}${who}<span class="dots" aria-hidden="true"></span>${room.turn.deadline ? ' · ' + countdownHtml(room.turn.deadline) : ''}</div>`;
    }
    if (room.waiting) {
      return `<div class="ctrl-msg">Ждём игроков: для раздачи нужны хотя бы двое за столом.${room.isOwner ? ' Посадите бота или дождитесь других.' : ''}</div>`;
    }
    if (room.nextHandAt) return `<div class="ctrl-msg">Следующая раздача через ${countdownHtml(room.nextHandAt)}</div>`;
    return '';
  }

  function roomTableHtml(ctxIn) {
    const room = store.room;
    const view = room.view;
    const n = view.seats.length;
    const you = room.you;
    const youIdx = you ? you.seat : 0; // зритель смотрит со стороны места 1
    const r = view.result;
    const winners = new Set(r && view.stage === 'finished' ? r.pots.flatMap(p => p.winners) : []);
    const highlight = new Set();
    if (r?.showdown) for (const id of r.pots[0]?.winners || []) (r.bestCards[id] || []).forEach(c => highlight.add(c));
    const seatName = id => {
      const s = view.seats.find(x => x.id === id);
      return s ? (s.isYou ? 'Вы' : s.name) : id;
    };
    const ctx = { view, dealHole: ctxIn.dealHole };
    const seats = view.seats.map((s, i) => {
      const rel = (i - youIdx + n) % n;
      const slot = room.seats[i];
      if (!slot || slot.kind === 'empty') return emptySeatHtml(i, rel, n, room);
      return seatHtml(s, rel, ctx, highlight, winners.has(s.id), roomSeatExtra(room, slot, i));
    }).join('');
    const board = Array.from({ length: 5 }, (_, i) => {
      const c = view.board[i];
      if (!c) return '<div class="card md slot" aria-hidden="true"></div>';
      const fresh = i >= ctxIn.boardFrom;
      return cardHtml(c, { size: 'md', hl: highlight.has(c), deal: fresh ? (i - ctxIn.boardFrom) * 220 : null });
    }).join('');

    const dis = store.busy ? ' disabled' : '';
    const info = [`<b>${esc(room.name)}</b>`, view.handNo ? `Раздача #${view.handNo}` : 'Раздач ещё не было', `Блайнды ${view.smallBlind}/${view.bigBlind}`];
    if (you) info.push(`Бай-ин ${fmt(you.buyIn)}`, `Раздач ${you.stats.handsPlayed} · в плюс ${you.stats.handsWon}`);
    else info.push('Вы наблюдаете');

    const free = room.seats.filter(s => s.kind === 'empty').length;
    const bots = room.seats.filter(s => s.kind === 'bot').length;
    const owner = room.isOwner && !room.closed
      ? `<div class="owner-tools" role="group" aria-label="Управление комнатой">
          <button type="button" class="btn small ghost" data-action="add-seat"${dis}${room.seats.length >= room.rules.maxSeats ? ' disabled title="Мест уже максимум"' : ''}>+ Место</button>
          <button type="button" class="btn small ghost" data-action="add-bot"${dis}${!free || bots >= room.rules.maxBots ? ' disabled title="Нет свободного места"' : ''}>+ Бот</button>
        </div>`
      : '';

    let right;
    if (you && !you.leaving) {
      const inHand = view.stage !== 'finished' && view.seats[you.seat]?.inHand && !view.seats[you.seat]?.folded;
      const away = you.away
        ? ''
        : `<button type="button" class="btn small ghost" data-action="away"${dis} title="Пропускать раздачи, не вставая из-за стола">Отойти</button>`;
      right = store.confirmLeave
        ? `<div class="leave-confirm" role="group" aria-label="Встать из-за стола?">Карты будут сброшены, фишки вернутся после раздачи.
             <button type="button" class="btn small danger" data-action="room-leave-yes">Встать</button>
             <button type="button" class="btn small ghost" data-action="leave-no">Остаться</button></div>`
        : `${away}<button type="button" class="btn small ghost" data-action="room-leave"${dis}${inHand ? ' data-confirm="1"' : ''}>Встать из-за стола</button>`;
    } else {
      right = `<button type="button" class="btn small ghost" data-action="room-lobby"${dis}>К списку комнат</button>`;
    }

    return `
    ${store.notice ? `<p class="pk-notice room-notice" role="status">${esc(store.notice)}</p>` : ''}
    <div class="table-screen room-screen">
      <div class="table-col game-scene">
        <div class="table-bar">
          <div class="tb-info">${info.map(x => `<span>${x}</span>`).join('')}</div>
          <div class="tb-actions">${owner}${right}</div>
        </div>
        <div class="table-wrap">
          <div class="rail"><div class="felt">
            <div class="center">
              ${resultHtml(view, seatName) || `<div class="pot">Банк <b>${fmt(view.totalPot)}</b></div>`}
              <div class="board" role="group" aria-label="Общие карты">${board}</div>
            </div>
            ${seats}
          </div></div>
        </div>
        <div class="controls game-dock">${roomControlsHtml(room)}</div>
      </div>
      <aside class="side-col">
        <section class="log-col" aria-label="Ход раздачи">
          <h3>Ход раздачи</h3>
          <ol class="log">${view.log.map(l => `<li>${esc(l)}</li>`).join('')}</ol>
        </section>
        <div data-slot="combos"></div>
      </aside>
    </div>`;
  }

  // ---------- Подсказка по комбинациям ----------
  // prefix — начало названия руки, которое присылает сервер (evaluator.ts): по нему подсвечиваем строку.
  // Порядок важен: «Стрит-флеш» проверяется раньше «Стрита», «Две пары» — раньше «Пары».
  const COMBOS = [
    { key: 'royal', prefix: 'Роял-флеш', name: 'Роял-флеш', cards: 'As Ks Qs Js Ts', desc: 'Туз, король, дама, валет, 10 одной масти' },
    { key: 'straight-flush', prefix: 'Стрит-флеш', name: 'Стрит-флеш', cards: '9h 8h 7h 6h 5h', desc: 'Пять карт подряд одной масти' },
    { key: 'quads', prefix: 'Каре', name: 'Каре', cards: 'Qc Qd Qh Qs 7d', desc: 'Четыре карты одного ранга' },
    { key: 'full-house', prefix: 'Фулл-хаус', name: 'Фулл-хаус', cards: 'Ks Kh Kd 4c 4s', desc: 'Сет и пара' },
    { key: 'flush', prefix: 'Флеш', name: 'Флеш', cards: 'Ad Jd 8d 6d 2d', desc: 'Пять карт одной масти, не подряд' },
    { key: 'straight', prefix: 'Стрит', name: 'Стрит', cards: 'Tc 9d 8h 7s 6c', desc: 'Пять карт подряд, масть любая' },
    { key: 'trips', prefix: 'Сет', name: 'Сет (тройка)', cards: '7s 7h 7d Kc 3s', desc: 'Три карты одного ранга' },
    { key: 'two-pair', prefix: 'Две пары', name: 'Две пары', cards: 'Js Jd 5c 5h As', desc: 'Две пары разного ранга' },
    { key: 'pair', prefix: 'Пара', name: 'Пара', cards: 'Th Ts Kd 6c 3h', desc: 'Две карты одного ранга' },
    { key: 'high', prefix: 'Старшая карта', name: 'Старшая карта', cards: 'Ac Qd 9s 5h 3c', desc: 'Нет комбинации — решает старшая карта' },
  ];

  /** Какая комбинация сейчас у игрока: по названию с сервера, а до флопа — пара или старшая карта. */
  function currentCombo(view) {
    const you = view.seats.find(s => s.isYou);
    if (!you || you.folded || you.cards.length !== 2 || you.cards.some(c => !c)) return null;
    if (you.handName) return COMBOS.find(c => you.handName.startsWith(c.prefix))?.key ?? null;
    return you.cards[0][0] === you.cards[1][0] ? 'pair' : 'high';
  }

  // Панель создаётся один раз и переставляется в каждую новую разметку стола:
  // так она не теряет состояние «открыта/свёрнута», а при перерисовке меняется только подсветка.
  const combosPanel = (() => {
    const rows = COMBOS.map(c => {
      const cards = c.cards.split(' ').map(card => `<span class="mini${isRed(card) ? ' red' : ''}">${rankText(card)}${SUIT[card[1]]}</span>`).join('');
      return `<li class="combo" data-combo="${c.key}">
        <div class="combo-head"><b>${c.name}</b><span class="combo-cards" aria-hidden="true">${cards}</span></div>
        <div class="combo-desc">${c.desc}<span class="combo-you" hidden> · у вас</span></div>
      </li>`;
    }).join('');
    const template = document.createElement('template');
    template.innerHTML = `<details class="combos">
      <summary data-action="combos"><span>Комбинации</span><small>от старшей к младшей</small></summary>
      <ol class="combo-list">${rows}</ol>
      <p class="combo-note">Считаются лучшие 5 из 7 карт: двух ваших и пяти общих. В стрите туз бывает и единицей: A-2-3-4-5.</p>
    </details>`;
    const panel = template.content.firstElementChild;
    panel.open = combosOpen;
    panel.addEventListener('toggle', () => {
      try { localStorage.setItem(COMBOS_KEY, panel.open ? 'open' : 'closed'); } catch {}
    });
    return panel;
  })();

  /** Подсвечивает текущую комбинацию игрока. */
  function updateCombos(view) {
    const mine = currentCombo(view);
    for (const row of combosPanel.querySelectorAll('.combo')) {
      const on = row.dataset.combo === mine;
      row.classList.toggle('mine', on);
      if (on) row.setAttribute('aria-current', 'true');
      else row.removeAttribute('aria-current');
      row.querySelector('.combo-you').hidden = !on;
    }
  }

  // ---------------------------------------------------------------------------
  // Отрисовка
  // ---------------------------------------------------------------------------
  function keyOf(el) {
    if (el.dataset?.action) return '[data-action="' + el.dataset.action + '"]';
    if (el.name) return '[name="' + el.name + '"]' + (el.type === 'radio' ? '[value="' + el.value + '"]' : '');
    return null;
  }

  function render() {
    const active = document.activeElement;
    if (requestedFocus) {
      focusKey = requestedFocus;
      requestedFocus = null;
    } else if (active && active !== document.body && root.contains(active)) {
      focusKey = keyOf(active);
    }

    let body;
    if (store.fatal) {
      body = `<div class="panel fatal"><p>${esc(store.fatal)}</p><button type="button" class="btn primary" data-action="retry">Повторить</button></div>`;
    } else if (store.room) {
      const view = store.room.view;
      syncRaise(view);
      const newHand = view.handNo !== shown.handNo;
      body = roomTableHtml({
        dealHole: newHand && view.stage !== 'finished',
        boardFrom: newHand ? 0 : Math.min(shown.board, view.board.length),
      });
      shown = { handNo: view.handNo, board: view.board.length };
    } else if (store.session && store.view) {
      const view = store.view;
      syncRaise(view);
      const newHand = view.handNo !== shown.handNo;
      body = tableHtml({
        session: store.session,
        view,
        busy: store.busy,
        raiseTo: store.raiseTo,
        closed: store.closed,
        confirmLeave: store.confirmLeave,
        dealHole: newHand,
        boardFrom: newHand ? 0 : Math.min(shown.board, view.board.length),
      });
      shown = { handNo: view.handNo, board: view.board.length };
    } else if (store.config) {
      body = lobbyHtml();
    } else {
      body = '<p class="loading muted">Загрузка…</p>';
    }
    section.classList.toggle('seated', Boolean(((store.session && store.view) || store.room) && !store.fatal));
    root.innerHTML = body;

    // CSP запрещает style="…" в разметке, поэтому координаты мест и задержки анимации ставим через CSSOM.
    for (const el of root.querySelectorAll('[data-pos]')) {
      const [x, y] = el.dataset.pos.split(',');
      el.style.left = x + '%';
      el.style.top = y + '%';
    }
    for (const el of root.querySelectorAll('[data-d]')) el.style.setProperty('--d', el.dataset.d + 'ms');

    const combosSlot = root.querySelector('[data-slot="combos"]');
    if (combosSlot) {
      updateCombos(store.view);
      combosSlot.replaceWith(combosPanel);
    }

    const log = root.querySelector('.log');
    if (log) log.scrollTop = log.scrollHeight;
    updateClocks();

    // Фокус пропал вместе со старой разметкой — возвращаем его на ту же кнопку или на первое действие.
    if (focusKey && (!document.activeElement || document.activeElement === document.body)) {
      const target = root.querySelector(focusKey + ':not(:disabled)') ||
        root.querySelector('.controls button:not(:disabled), [name="sit"]:not(:disabled), [data-action="retry"]');
      target?.focus({ preventScroll: true });
    }
  }

  /** При новом круге торговли ползунок рейза — на минимум. */
  function syncRaise(view) {
    const L = view.legal;
    const key = L ? `${view.handNo}:${view.stage}:${view.currentBet}:${L.minRaiseTo}` : '';
    if (key !== store.raiseKey) {
      store.raiseKey = key;
      if (L) store.raiseTo = L.minRaiseTo;
    }
  }

  function updateRaiseControls() {
    const view = store.view;
    const legal = view?.legal;
    if (!legal) return;
    const range = root.querySelector('input[name=raise]');
    const num = root.querySelector('input[name=raiseNum]');
    const btn = root.querySelector('[data-action=raise]');
    if (range) range.value = String(store.raiseTo);
    if (num && document.activeElement !== num) num.value = String(store.raiseTo);
    if (btn) btn.innerHTML = `${raiseLabel(view, store.raiseTo, legal)} <kbd>R</kbd>`;
  }

  let toastTimer = 0;
  function showError(error) {
    toast.textContent = error instanceof Error ? error.message : String(error);
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), 4500);
  }

  /** Короткое сообщение для экранного диктора: что произошло за столом. */
  function announce(view) {
    const text = view.stage === 'finished' && view.result ? view.result.summary : view.log[view.log.length - 1];
    if (text && announcer.textContent !== text) announcer.textContent = text;
  }

  // ---------------------------------------------------------------------------
  // Загрузка
  // ---------------------------------------------------------------------------
  function setBalance(balance) {
    store.balance = balance;
    if (store.config) store.config.balance = balance;
    SD.setBalance(balance);
  }

  function clampForm() {
    const cfg = store.config;
    if (!cfg) return;
    const maxBuy = Math.min(cfg.maxBuyIn, store.balance);
    if (!store.form.buyIn) store.form.buyIn = 50 * cfg.bigBlind;
    store.form.buyIn = Math.max(cfg.minBuyIn, Math.min(store.form.buyIn, maxBuy));
    store.form.bots = Math.max(1, Math.min(store.form.bots, cfg.maxBots));
  }

  async function loadLobby(token) {
    const [cfg, hands, rooms] = await Promise.all([api.config(), api.history(), roomApi.list().catch(() => null)]);
    if (token !== epoch) return;
    store.config = cfg;
    store.history = hands;
    if (rooms) store.rooms = rooms;
    setBalance(cfg.balance);
    clampForm();
  }

  async function load() {
    const token = epoch;
    try {
      const st = await api.state();
      if (token !== epoch) return;
      setBalance(st.balance);
      if (st.roomId) {
        await openRoom(st.roomId);
        return;
      }
      if (st.session) {
        if (!store.config) store.config = await api.config();
        if (token !== epoch) return;
        store.session = st.session;
        store.view = st.session.view;
        // Стол восстановлен (перезагрузка, другая вкладка) — без анимации раздачи.
        shown = { handNo: st.session.view.handNo, board: st.session.view.board.length };
      } else {
        store.session = null;
        store.view = null;
        await loadLobby(token);
      }
      store.closed = null;
      store.fatal = '';
    } catch (error) {
      if (token !== epoch || error.status === 401) return; // при 401 cases.js сам откроет вход
      store.fatal = 'Не удалось загрузить покер. ' + error.message;
    }
    if (token === epoch) render();
  }

  // ---------------------------------------------------------------------------
  // Ходы
  // ---------------------------------------------------------------------------
  function frameDelay(prev, cur) {
    if (!prev || prev.handNo !== cur.handNo) return 1300; // раздача карт
    const newCards = cur.board.length - prev.board.length;
    return newCards > 0 ? 900 + newCards * 220 : 750;
  }

  /** Проигрываем кадры: ходы ботов появляются по одному. */
  async function playResponse(resp, token) {
    setBalance(resp.balance);
    if (resp.session) {
      let prev = store.view;
      for (let i = 0; i < resp.frames.length; i++) {
        if (token !== epoch) return;
        const frame = resp.frames[i];
        store.view = frame;
        store.session = { ...resp.session, view: frame };
        render();
        announce(frame);
        if (i < resp.frames.length - 1) await sleep(frameDelay(prev, frame));
        prev = frame;
      }
      if (token !== epoch) return;
      store.session = resp.session;
      store.view = resp.session.view;
      announce(store.view);
    }
    store.closed = resp.closed;
  }

  async function run(request) {
    if (store.busy) return;
    const token = epoch;
    store.busy = true;
    store.confirmLeave = false;
    render();
    try {
      await playResponse(await request(), token);
    } catch (error) {
      if (token !== epoch || error.status === 401) return;
      showError(error);
      if (error.code === 'insufficient_funds' && typeof error.details?.balance === 'number') setBalance(error.details.balance);
      // Стол мог измениться в другой вкладке или ход устарел — перечитываем состояние.
      if ([400, 404, 409].includes(error.status)) {
        const st = await api.state().catch(() => null);
        if (st && token === epoch) {
          setBalance(st.balance);
          store.session = st.session;
          store.view = st.session?.view ?? null;
          if (!st.session) await loadLobby(token).catch(() => {});
        }
      }
    } finally {
      if (token === epoch) {
        store.busy = false;
        render();
      }
    }
  }

  const act = action => (store.room ? roomRun(() => roomApi.act(store.room.id, action)) : run(() => api.act(action)));

  function sit() {
    const { buyIn, bots } = store.form;
    if (!pendingSit || pendingSit.buyIn !== buyIn || pendingSit.bots !== bots) pendingSit = { buyIn, bots, requestId: SD.uuid() };
    const body = pendingSit;
    store.notice = '';
    return run(async () => {
      try {
        const resp = await api.sit(body);
        pendingSit = null;
        return resp;
      } catch (error) {
        // Ответ сервера окончательный; при сбое сети повтор уйдёт с тем же requestId и не спишет бай-ин дважды.
        if (error.status !== 0) pendingSit = null;
        throw error;
      }
    });
  }

  async function leave() {
    if (store.busy) return;
    const token = epoch;
    store.busy = true;
    store.confirmLeave = false;
    render();
    try {
      const resp = await api.leave();
      if (token !== epoch) return;
      setBalance(resp.balance);
      const c = resp.closed;
      if (c) {
        store.notice = c.cashOut > 0
          ? `Вы встали из-за стола: на баланс вернулось ${SD.coins(c.cashOut)} (${signed(c.profit)} за игру).`
          : 'Вы встали из-за стола без фишек.';
      }
      await toLobby(token);
    } catch (error) {
      if (token !== epoch || error.status === 401) return;
      showError(error);
      if (error.status === 404) await load();
    } finally {
      if (token === epoch) {
        store.busy = false;
        render();
      }
    }
  }

  async function toLobby(token = epoch) {
    if (store.closed?.reason === 'bust') {
      store.notice = `Фишки закончились: бай-ин ${SD.coins(store.session?.buyIn ?? 0)} проигран. Можно сесть снова.`;
    }
    store.session = null;
    store.view = null;
    store.closed = null;
    await loadLobby(token);
    if (token === epoch) render();
  }

  function setRaise(value) {
    const L = store.view?.legal;
    if (!L || !Number.isFinite(value)) return;
    store.raiseTo = Math.max(L.minRaiseTo, Math.min(L.maxRaiseTo, Math.round(value)));
    updateRaiseControls();
  }

  function raiseNow() {
    const L = store.view?.legal;
    if (!L?.canRaise) return;
    act(store.raiseTo >= L.maxRaiseTo ? { type: 'allin' } : { type: 'raise', amount: store.raiseTo });
  }

  function setBuyIn(value) {
    const cfg = store.config;
    if (!cfg || !Number.isFinite(value)) return;
    const v = Math.max(cfg.minBuyIn, Math.min(cfg.maxBuyIn, store.balance, Math.round(value)));
    store.form.buyIn = v;
    const number = root.querySelector('input[name=buyInNum]');
    const range = root.querySelector('input[name=buyIn]');
    const hint = root.querySelector('#pk-buyin-hint');
    if (number && document.activeElement !== number) number.value = String(v);
    if (range) range.value = String(v);
    if (hint) hint.textContent = buyInHint(v);
  }

  // ---------------------------------------------------------------------------
  // Комнаты: загрузка, опрос и действия
  // ---------------------------------------------------------------------------
  const ROOM_POLL_MS = 1000;
  const LOBBY_POLL_MS = 5000;

  async function loadRooms(token = epoch) {
    try {
      const data = await roomApi.list();
      if (token !== epoch) return;
      store.rooms = data;
      setBalance(data.balance);
      clampForm();
    } catch (error) {
      if (token === epoch && error.status !== 401) showError(error);
    }
    // Не перерисовываем под рукой у игрока, который заполняет форму.
    if (token === epoch && !store.room && !store.session && !root.querySelector('.room-form')?.contains(document.activeElement)) render();
  }

  /** Список комнат обновляется сам, пока открыта вкладка «Комнаты». */
  function scheduleLobby() {
    clearTimeout(lobbyTimer);
    lobbyTimer = setTimeout(async () => {
      if (!section.hidden && !store.room && !store.session && store.lobbyTab === 'rooms' && !store.busy && !document.hidden) await loadRooms();
      if (SD.user) scheduleLobby();
    }, LOBBY_POLL_MS);
  }

  function schedulePoll(delay = ROOM_POLL_MS) {
    clearTimeout(pollTimer);
    if (store.room) pollTimer = setTimeout(pollRoom, delay);
  }

  /** Опрос открытой комнаты: сервер отвечает 204, если с нашей версии ничего не изменилось. */
  async function pollRoom() {
    const room = store.room;
    if (!room) return;
    if (polling || store.busy || section.hidden) {
      schedulePoll(section.hidden ? 3000 : ROOM_POLL_MS);
      return;
    }
    polling = true;
    const token = epoch;
    try {
      const resp = await roomApi.get(room.id, room.version);
      if (resp && token === epoch && store.room?.id === room.id && !store.busy) applyRoom(resp);
    } catch (error) {
      if (token === epoch && error.status === 404) closeRoom('Комната закрыта.');
    } finally {
      polling = false;
      if (token === epoch) schedulePoll(document.hidden ? 4000 : ROOM_POLL_MS);
    }
  }

  /** Новое состояние комнаты от сервера. */
  function applyRoom(resp) {
    const prev = store.room;
    const room = resp.room;
    store.clockOffset = resp.serverNow - Date.now();
    setBalance(resp.balance);
    if (store.rooms) store.rooms.currentRoomId = room.you ? room.id : store.rooms.currentRoomId === room.id ? null : store.rooms.currentRoomId;
    // Игрока подняли из-за стола без его запроса: проиграл фишки или долго не отвечал.
    if (prev?.id === room.id && prev.you && !room.you && !resp.left) {
      const stack = prev.view.seats[prev.you.seat]?.stack ?? 0;
      store.notice = prev.you.leaving
        ? 'Вы встали из-за стола, фишки вернулись на баланс.'
        : stack === 0 || prev.view.stage !== 'finished'
          ? 'Фишки закончились — вы встали из-за стола. Можно сесть снова.'
          : 'Вы долго отсутствовали — место освобождено, фишки вернулись на баланс.';
    }
    if (room.closed) {
      closeRoom('Комната закрыта: за столом не осталось игроков.');
      return;
    }
    store.room = room;
    store.view = room.view;
    announce(room.view);
    render();
  }

  async function openRoom(id) {
    const token = epoch;
    store.busy = true;
    render();
    try {
      if (!store.config) store.config = await api.config();
      const resp = await roomApi.get(id);
      if (token !== epoch) return;
      store.notice = '';
      store.confirmLeave = false;
      shown = { handNo: resp.room.view.handNo, board: resp.room.view.board.length };
      clampForm();
      applyRoom(resp);
      schedulePoll();
    } catch (error) {
      if (token !== epoch || error.status === 401) return;
      showError(error);
      if (error.status === 404) await loadRooms(token);
    } finally {
      if (token === epoch) {
        store.busy = false;
        render();
      }
    }
  }

  function closeRoom(notice) {
    clearTimeout(pollTimer);
    store.room = null;
    store.view = null;
    store.confirmLeave = false;
    store.lobbyTab = 'rooms';
    if (notice) store.notice = notice;
    render();
    loadRooms();
  }

  /** Запрос, меняющий стол комнаты: кнопки заблокированы до ответа. */
  async function roomRun(request) {
    if (store.busy || !store.room) return null;
    const token = epoch;
    store.busy = true;
    store.confirmLeave = false;
    render();
    try {
      const resp = await request();
      if (token === epoch) applyRoom(resp);
      return resp;
    } catch (error) {
      if (token !== epoch || error.status === 401) return null;
      showError(error);
      if ([400, 404, 409].includes(error.status) && store.room) {
        const fresh = await roomApi.get(store.room.id).catch(() => null);
        if (fresh && token === epoch) applyRoom(fresh);
        else if (error.code === 'room_not_found' || error.code === 'room_closed') closeRoom('Комната закрыта.');
      }
      return null;
    } finally {
      if (token === epoch) {
        store.busy = false;
        render();
      }
    }
  }

  async function createRoom() {
    if (store.busy) return;
    const f = store.roomForm;
    const buyIn = store.form.buyIn;
    const key = JSON.stringify([f.name.trim(), f.seats, f.bots, buyIn]);
    if (!pendingCreate || pendingCreate.key !== key) pendingCreate = { key, requestId: SD.uuid() };
    const token = epoch;
    store.busy = true;
    render();
    try {
      const resp = await roomApi.create({ name: f.name.trim() || undefined, seats: f.seats, bots: f.bots, buyIn, requestId: pendingCreate.requestId });
      pendingCreate = null;
      if (token !== epoch) return;
      store.notice = '';
      shown = { handNo: -1, board: 0 };
      f.name = '';
      applyRoom(resp);
      schedulePoll();
    } catch (error) {
      // Сбой сети — повтор уйдёт с тем же requestId и не спишет бай-ин дважды.
      if (error.status !== 0) pendingCreate = null;
      if (token !== epoch || error.status === 401) return;
      showError(error);
      if (error.code === 'already_seated') await loadRooms(token);
    } finally {
      if (token === epoch) {
        store.busy = false;
        render();
      }
    }
  }

  async function joinRoom(seat) {
    const room = store.room;
    if (!room || store.busy) return;
    const buyIn = store.form.buyIn;
    const key = JSON.stringify([room.id, seat, buyIn]);
    if (!pendingJoin || pendingJoin.key !== key) pendingJoin = { key, requestId: SD.uuid() };
    const body = { buyIn, requestId: pendingJoin.requestId, ...(seat == null ? {} : { seat }) };
    store.notice = '';
    try {
      const resp = await roomRun(async () => {
        try {
          return await roomApi.join(room.id, body);
        } catch (error) {
          if (error.status !== 0) pendingJoin = null;
          throw error;
        }
      });
      if (resp) pendingJoin = null;
    } finally {
      schedulePoll();
    }
  }

  async function roomLeave() {
    const room = store.room;
    if (!room) return;
    const resp = await roomRun(() => roomApi.leave(room.id));
    if (!resp?.left) return;
    const l = resp.left;
    const text = l.pending
      ? 'Карты сброшены. Фишки вернутся на баланс, как только закончится раздача.'
      : l.cashOut > 0
        ? `Вы встали из-за стола: на баланс вернулось ${SD.coins(l.cashOut)} (${signed(l.profit)} за игру).`
        : 'Вы встали из-за стола без фишек.';
    closeRoom(text);
  }

  /** Таймеры хода и паузы между раздачами — по часам сервера. */
  function updateClocks() {
    if (!store.room) return;
    const now = Date.now() + store.clockOffset;
    const total = (store.room.rules.turnSeconds || 30) * 1000;
    for (const el of root.querySelectorAll('[data-deadline]')) {
      const left = Math.max(0, Number(el.dataset.deadline) - now);
      el.firstElementChild.style.width = Math.min(100, (left / total) * 100).toFixed(1) + '%';
      el.classList.toggle('low', left < 8000);
    }
    for (const el of root.querySelectorAll('[data-countdown]')) {
      const seconds = Math.max(0, Math.ceil((Number(el.dataset.countdown) - now) / 1000));
      const text = seconds + ' с';
      if (el.textContent !== text) el.textContent = text;
    }
  }
  setInterval(updateClocks, 250);

  // ---------------------------------------------------------------------------
  // События
  // ---------------------------------------------------------------------------
  root.addEventListener('click', event => {
    const el = event.target.closest('[data-action], button[data-stake]');
    if (!el || el.disabled) return;
    if (el.dataset.stake) {
      if (el.closest('.raise')) {
        const legal = store.view?.legal;
        if (legal?.canRaise) setRaise(stakeControls.adjust(store.raiseTo, el.dataset.stake, legal.minRaiseTo, legal.maxRaiseTo));
      } else {
        const cfg = store.config;
        if (cfg?.isActive) setBuyIn(stakeControls.adjust(store.form.buyIn, el.dataset.stake, cfg.minBuyIn, Math.min(cfg.maxBuyIn, store.balance)));
      }
      return;
    }
    switch (el.dataset.action) {
      case 'fold': act({ type: 'fold' }); break;
      case 'check': act({ type: 'check' }); break;
      case 'call': act({ type: 'call' }); break;
      case 'raise': raiseNow(); break;
      case 'preset': setRaise(Number(el.dataset.to)); break;
      case 'next': run(api.nextHand); break;
      case 'leave':
        if (el.dataset.confirm) {
          store.confirmLeave = true;
          requestedFocus = '[data-action="leave-no"]';
          render();
        } else {
          leave();
        }
        break;
      case 'leave-yes': leave(); break;
      case 'leave-no':
        store.confirmLeave = false;
        requestedFocus = store.room ? '[data-action="room-leave"]' : '[data-action="leave"]';
        render();
        break;
      case 'to-lobby': toLobby().catch(showError); break;
      // ---- комнаты ----
      case 'tab':
        store.lobbyTab = el.dataset.tab === 'rooms' ? 'rooms' : 'solo';
        try { localStorage.setItem(TAB_KEY, store.lobbyTab); } catch {}
        store.notice = '';
        requestedFocus = `[data-action="tab"][data-tab="${store.lobbyTab}"]`;
        render();
        if (store.lobbyTab === 'rooms') loadRooms();
        break;
      case 'refresh-rooms': loadRooms(); break;
      case 'open-room': openRoom(Number(el.dataset.room)); break;
      case 'room-lobby': closeRoom(); break;
      case 'join-seat': joinRoom(Number(el.dataset.seat)); break;
      case 'room-leave':
        if (el.dataset.confirm) {
          store.confirmLeave = true;
          requestedFocus = '[data-action="leave-no"]';
          render();
        } else {
          roomLeave();
        }
        break;
      case 'room-leave-yes': roomLeave(); break;
      case 'away': roomRun(() => roomApi.away(store.room.id, true)); break;
      case 'back': roomRun(() => roomApi.away(store.room.id, false)); break;
      case 'add-seat': roomRun(() => roomApi.addSeat(store.room.id)); break;
      case 'add-bot': roomRun(() => roomApi.addBot(store.room.id, el.dataset.seat == null ? null : Number(el.dataset.seat))); break;
      case 'remove-bot': roomRun(() => roomApi.removeBot(store.room.id, Number(el.dataset.seat))); break;
      case 'retry':
        store.fatal = '';
        render();
        load();
        break;
    }
  });

  root.addEventListener('input', event => {
    const t = event.target;
    if (t.name === 'raise' || t.name === 'raiseNum') setRaise(Number(t.value));
    if (t.name === 'buyIn' || t.name === 'buyInNum') setBuyIn(Number(t.value));
    if (t.name === 'roomName') store.roomForm.name = t.value;
  });

  root.addEventListener('change', event => {
    const t = event.target;
    if (t.name === 'bots') {
      store.form.bots = Number(t.value);
      render();
    }
    if (t.name === 'roomSeats' || t.name === 'roomBots') {
      const f = store.roomForm;
      if (t.name === 'roomSeats') f.seats = Number(t.value);
      else f.bots = Number(t.value);
      f.bots = Math.min(f.bots, f.seats - 1);
      render();
    }
    if (t.name === 'raiseNum') t.value = String(store.raiseTo);
    if (t.name === 'buyInNum') t.value = String(store.form.buyIn);
  });

  root.addEventListener('submit', event => {
    event.preventDefault();
    const form = event.target;
    if (form.classList.contains('room-form')) createRoom();
    else if (form.classList.contains('join-form')) joinRoom(null);
    else sit();
  });

  // Горячие клавиши: F — фолд, C — чек/колл, R — рейз, Enter или N — следующая раздача.
  // e.code работает и в русской раскладке.
  document.addEventListener('keydown', event => {
    if (event.ctrlKey || event.metaKey || event.altKey || store.busy || section.hidden) return;
    if (document.querySelector('dialog[open]')) return;
    const view = store.view;
    if ((!store.session && !store.room) || !view) return;
    const target = event.target;
    if (target.matches?.('input, select, textarea')) {
      if (event.key === 'Enter' && target.name === 'raiseNum') raiseNow();
      return;
    }
    if (view.stage === 'finished') {
      if (store.room) return; // в комнате раздачи начинаются сами
      if ((event.code === 'Enter' || event.code === 'KeyN') && !store.closed && !target.matches?.('button, a, summary')) {
        event.preventDefault();
        run(api.nextHand);
      }
      return;
    }
    const L = view.legal;
    if (!L) return;
    if (event.code === 'KeyF') act({ type: 'fold' });
    else if (event.code === 'KeyC') act({ type: L.canCheck ? 'check' : 'call' });
    else if (event.code === 'KeyR') raiseNow();
  });

  document.addEventListener('focusin', event => {
    if (!root.contains(event.target)) focusKey = null;
  });

  // Баланс изменился в другом месте сайта (пополнение) или игрок вышел из аккаунта.
  document.addEventListener('scrumdrop:user', event => {
    const user = event.detail;
    if (!user) {
      reset();
      return;
    }
    if (user.balance === store.balance) return;
    store.balance = user.balance;
    if (store.config) store.config.balance = user.balance;
    if (store.config && !store.session && !store.room && !store.busy && !section.hidden) {
      clampForm();
      render();
    }
  });

  function reset() {
    epoch += 1;
    clearTimeout(pollTimer);
    clearTimeout(lobbyTimer);
    pendingCreate = null;
    pendingJoin = null;
    Object.assign(store, freshStore());
    shown = { handNo: -1, board: 0 };
    pendingSit = null;
    focusKey = null;
    announcer.textContent = '';
    section.classList.remove('seated');
    root.replaceChildren();
  }

  /** Вызывается из cases.js, когда открывается раздел #poker. */
  function open() {
    if (!SD.user) return;
    scheduleLobby();
    if (store.room) {
      render();
      schedulePoll(0);
      return;
    }
    if (store.busy || store.closed) {
      render();
      return;
    }
    if (!store.config && !store.session) render(); // «Загрузка…»
    load();
  }

  window.ScrumDropPoker = Object.freeze({ open, reset });
})();
