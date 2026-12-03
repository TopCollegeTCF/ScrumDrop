'use strict';
// ScrumDrop — админ-панель (#admin). Работает поверх общих функций из cases.js (window.ScrumDrop).
// Данные приходят из /api/admin; сервер сам проверяет роль на каждый запрос.

(() => {
  const app = window.ScrumDrop;
  if (!app) return;

  const get = id => document.getElementById(id);
  const numberFormat = new Intl.NumberFormat('ru-RU');
  const dateFormat = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
  const num = n => numberFormat.format(n);
  const date = value => (value ? dateFormat.format(new Date(value)) : '—');
  const signed = n => (n > 0 ? '+' : n < 0 ? '−' : '') + num(Math.abs(n));
  function plural(n, one, few, many) {
    const m10 = n % 10, m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return one;
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
    return many;
  }
  const operations = n => num(n) + ' ' + plural(n, 'операция', 'операции', 'операций');

  const TYPE_LABELS = {
    top_up: 'Пополнение',
    admin_adjust: 'Корректировка',
    signup_bonus: 'Стартовый бонус',
    bonus: 'Бонус',
    bet: 'Ставка',
    win: 'Выигрыш',
    refund: 'Возврат',
    case_open: 'Открытие кейса',
    skin_buy: 'Покупка скина',
    skin_sell: 'Продажа скина',
    skin_upgrade: 'Монеты в Апгрейдере',
  };
  const STATUS_LABELS = { pending: 'В игре', won: 'Выигрыш', lost: 'Проигрыш', void: 'Возврат' };
  const ROLE_LABELS = { user: 'игрок', admin: 'администратор' };
  const VIEW_TITLES = {
    overview: 'Обзор',
    users: 'Игроки',
    user: 'Игрок',
    transactions: 'Операции',
    bets: 'Игры',
    actions: 'Журнал администраторов',
    backup: 'Резервные копии',
  };

  // -------------------------------------------------------------------------
  // Мелкие помощники для DOM. Текст всегда через textContent — данные игроков не исполняются.
  // -------------------------------------------------------------------------
  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (value === undefined || value === null) continue;
      if (key === 'dataset') Object.assign(node.dataset, value);
      else if (key in node) node[key] = value;
      else node.setAttribute(key, value);
    }
    for (const child of children) if (child !== null && child !== undefined && child !== false) node.append(child);
    return node;
  }

  const userLink = user => el('a', { href: '#admin/users/' + user.id, className: 'admin-user-link' }, user.username);
  const money = (n, sign = false) => el('span', { className: 'admin-money', dataset: { sign: n > 0 ? 'plus' : n < 0 ? 'minus' : 'zero' } }, sign ? signed(n) : num(n));

  function row(...cells) {
    const tr = document.createElement('tr');
    for (const cell of cells) {
      const td = document.createElement('td');
      if (cell instanceof Node) td.append(cell);
      else td.textContent = cell ?? '—';
      tr.append(td);
    }
    return tr;
  }

  function emptyRow(tbody, text) {
    const columns = tbody.closest('table').tHead.rows[0].cells.length;
    const td = el('td', { colSpan: columns, className: 'admin-empty' }, text);
    tbody.replaceChildren(el('tr', {}, td));
  }

  function showError(error) {
    const box = get('admin-error');
    box.textContent = error ? error.message : '';
    box.hidden = !error;
  }

  // -------------------------------------------------------------------------
  // Строки таблиц
  // -------------------------------------------------------------------------
  function transactionDetails(t) {
    if (t.type === 'admin_adjust' && t.admin) {
      return (t.admin.username || 'консоль') + ': ' + (t.admin.reason || '—');
    }
    return t.caseName || t.game?.name || '';
  }

  function transactionRow(t, withUser = true) {
    const cells = [date(t.createdAt)];
    if (withUser) cells.push(userLink(t.user));
    cells.push(el('span', { className: 'admin-type', dataset: { type: t.type } }, TYPE_LABELS[t.type] || t.type));
    cells.push(money(t.amount, true), num(t.balanceAfter), transactionDetails(t));
    return row(...cells);
  }

  function betRow(b, withUser = true) {
    const cells = [date(b.createdAt)];
    if (withUser) cells.push(userLink(b.user));
    cells.push(b.game.name, num(b.amount), b.status === 'pending' ? '—' : num(b.payout));
    cells.push(el('span', { className: 'admin-status', dataset: { status: b.status } }, STATUS_LABELS[b.status] || b.status));
    return row(...cells);
  }

  function actionText(a) {
    if (a.action === 'balance_adjust') return 'Баланс ' + signed(a.amount);
    if (a.action === 'ban') return 'Бан ' + (a.details?.until ? 'до ' + date(a.details.until) : 'навсегда');
    if (a.action === 'unban') return 'Бан снят';
    if (a.action === 'role_change') {
      if (a.details?.created) return 'Создан администратор';
      if (a.details?.mainAdmin) return 'Назначен главным администратором';
      return 'Роль: ' + (ROLE_LABELS[a.details?.from] || a.details?.from) + ' → ' + (ROLE_LABELS[a.details?.to] || a.details?.to);
    }
    return a.action;
  }

  function actionRow(a, withTarget = true) {
    const admin = a.admin ? userLink(a.admin) : el('span', { className: 'admin-muted' }, 'консоль');
    const cells = [date(a.createdAt), admin];
    if (withTarget) cells.push(userLink(a.target));
    cells.push(actionText(a), a.reason || '');
    return row(...cells);
  }

  // -------------------------------------------------------------------------
  // Ленты с «Показать ещё»: игроки, операции, ставки, журнал
  // -------------------------------------------------------------------------
  function feed({ path, rows, more, status, form, render, empty, describe }) {
    const state = { offset: 0, loading: false, request: 0, params: {} };
    const pageSize = 50;

    async function load(reset) {
      const request = ++state.request;
      if (reset) {
        state.offset = 0;
        status.textContent = 'Загружаем…';
        more.hidden = true;
      }
      state.loading = true;
      more.disabled = true;
      const query = new URLSearchParams({ limit: pageSize, offset: state.offset });
      for (const [key, value] of Object.entries(state.params)) if (value) query.set(key, value);
      try {
        const data = await app.api(path + '?' + query);
        if (request !== state.request) return;
        showError(null);
        const items = data.items || data.users;
        if (reset) rows.replaceChildren();
        rows.append(...items.map(render));
        state.offset += items.length;
        if (!state.offset) emptyRow(rows, empty);
        more.hidden = data.hasMore === undefined ? state.offset >= data.total : !data.hasMore;
        status.textContent = describe ? describe(data, state.offset) : '';
      } catch (error) {
        if (request !== state.request) return;
        status.textContent = '';
        showError(error);
      } finally {
        if (request === state.request) {
          state.loading = false;
          more.disabled = false;
        }
      }
    }

    more.onclick = () => { if (!state.loading) load(false); };
    if (form) {
      form.onsubmit = event => {
        event.preventDefault();
        state.params = { ...state.params, ...Object.fromEntries(new FormData(form)) };
        load(true);
      };
      // Выпадающие списки применяются сразу, поиск — по Enter или кнопке.
      for (const select of form.querySelectorAll('select')) select.onchange = () => form.requestSubmit();
    }

    return {
      open(extra = {}) {
        state.params = { ...(form ? Object.fromEntries(new FormData(form)) : {}), ...extra };
        load(true);
      },
    };
  }

  const users = feed({
    path: '/admin/users',
    rows: get('admin-users-rows'),
    more: get('admin-users-more'),
    status: get('admin-users-status'),
    form: get('admin-users-filter'),
    empty: 'Никого не нашли.',
    describe: (data, shown) => 'Найдено: ' + num(data.total) + (shown < data.total ? ' · показано ' + num(shown) : ''),
    render: u => {
      const name = el('div', { className: 'admin-player' },
        userLink({ id: u.id, username: u.displayName }),
        el('small', {}, '@' + u.username + ' · id ' + u.id),
        u.role === 'admin'
          ? el('span', { className: 'admin-role', dataset: { role: u.isMainAdmin ? 'main' : 'admin' } }, u.isMainAdmin ? 'главный админ' : 'админ')
          : null,
        u.banned ? el('span', { className: 'admin-role', dataset: { role: 'banned' } }, 'бан') : null);
      return row(name, u.email, num(u.balance), num(u.topUpSum), num(u.bets), num(u.openings), date(u.createdAt), date(u.lastLoginAt));
    },
  });

  const transactions = feed({
    path: '/admin/transactions',
    rows: get('admin-transactions-rows'),
    more: get('admin-transactions-more'),
    status: get('admin-transactions-status'),
    form: get('admin-transactions-filter'),
    empty: 'Операций нет.',
    render: t => transactionRow(t),
  });

  const bets = feed({
    path: '/admin/bets',
    rows: get('admin-bets-rows'),
    more: get('admin-bets-more'),
    status: get('admin-bets-status'),
    form: get('admin-bets-filter'),
    empty: 'Ставок нет.',
    render: b => betRow(b),
  });

  const actions = feed({
    path: '/admin/actions',
    rows: get('admin-actions-rows'),
    more: get('admin-actions-more'),
    status: get('admin-actions-status'),
    empty: 'Администраторы ещё ничего не меняли.',
    render: a => actionRow(a),
  });

  /** «Операции игрока N»: подпись над лентой и ссылка, чтобы снять фильтр. */
  function showUserFilter(view, userId) {
    const box = get(view).querySelector('[data-user-filter]');
    box.hidden = !userId;
    if (userId) box.firstElementChild.textContent = 'Только игрок с id ' + userId + '.';
  }

  // -------------------------------------------------------------------------
  // Обзор
  // -------------------------------------------------------------------------
  let gamesLoaded = false;

  function metric(label, value, note) {
    return el('div', {}, el('dt', {}, label), el('dd', {}, value), note ? el('p', {}, note) : null);
  }

  function fillGameFilter(games) {
    if (gamesLoaded) return;
    gamesLoaded = true;
    const select = get('admin-bets-filter').elements.game;
    for (const game of games) select.add(new Option(game.name, game.code));
  }

  async function openOverview() {
    const metrics = get('admin-metrics');
    try {
      const s = await app.api('/admin/stats');
      showError(null);
      metrics.replaceChildren(
        metric('Игроков', num(s.users.total), '+' + num(s.users.new24h) + ' за сутки · администраторов: ' + num(s.users.admins)),
        metric('Заходили за сутки', num(s.users.active24h)),
        metric('Монет у игроков', num(s.users.playersBalance), 'без администраторов'),
        metric('Пополнения', num(s.topUps.sum), operations(s.topUps.count) + ' · игроков: ' + num(s.topUps.players)),
        metric('Пополнения за сутки', num(s.topUps.sum24h), operations(s.topUps.count24h)),
        metric('Корректировки', '+' + num(s.adminAdjust.credited) + ' / −' + num(s.adminAdjust.debited), operations(s.adminAdjust.count) + ' администраторов'),
        metric('Кейсов открыто', num(s.cases.openings), 'потрачено ' + num(s.cases.spent) + ' · за сутки ' + num(s.cases.openings24h)),
        metric('Стартовые бонусы', num(s.signupBonusSum)),
      );
      const tbody = get('admin-games');
      tbody.replaceChildren(...s.games.map(g => {
        const name = el('span', {}, g.name, g.isActive ? null : el('small', { className: 'admin-muted' }, ' · выключена'));
        return row(name, num(g.bets), num(g.players), num(g.staked), num(g.paidOut), money(g.staked - g.paidOut, true), num(g.pending));
      }));
      fillGameFilter(s.games);
    } catch (error) {
      showError(error);
    }
  }

  // -------------------------------------------------------------------------
  // Карточка игрока и изменение баланса
  // -------------------------------------------------------------------------
  let currentUser = null;
  let userRequest = 0;
  let pendingAdjust = null; // { userId, amount, requestId } — тот же requestId при повторе после сбоя сети

  function renderUser(data) {
    const u = data.user;
    currentUser = u;
    const self = app.user?.id === u.id;
    get('admin-user-name').textContent = u.displayName;
    const role = get('admin-user-role');
    role.textContent = u.isMainAdmin ? 'главный администратор' : u.role === 'admin' ? 'администратор' : u.ban?.active ? 'заблокирован' : 'игрок';
    role.dataset.role = u.isMainAdmin ? 'main' : u.ban?.active ? 'banned' : u.role;
    get('admin-user-meta').textContent = '@' + u.username + ' · ' + u.email + ' · id ' + u.id + (self ? ' · это вы' : '');
    document.title = 'ScrumDrop — ' + u.displayName + ' · Админ-панель';

    const facts = [
      ['Регистрация', date(u.createdAt)],
      ['Последний вход', date(u.lastLoginAt)],
      ['Активных сессий', num(u.activeSessions)],
      ['Пополнено', num(u.stats.topUpSum) + ' (' + num(u.stats.topUpCount) + ')'],
      ['Корректировки', signed(u.stats.adminAdjustSum)],
      ['Стартовый бонус', num(u.stats.signupBonusSum)],
      ['Ставок', num(u.stats.bets)],
      ['Поставлено / выплачено', num(u.stats.staked) + ' / ' + num(u.stats.paidOut)],
      ['Кейсов открыто', num(u.stats.openings) + ' · потрачено ' + num(u.stats.casesSpent)],
      ['Предметов', num(u.stats.items)],
    ];
    get('admin-user-facts').replaceChildren(...facts.map(([k, v]) => el('div', {}, el('dt', {}, k), el('dd', {}, v))));
    get('admin-user-ledger').hidden = u.ledgerOk;

    const toggle = get('admin-role-toggle');
    // С главного администратора права снять нельзя — сервер всё равно откажет (403 main_admin_protected).
    toggle.hidden = self || Boolean(u.isMainAdmin);
    get('admin-main-note').hidden = !u.isMainAdmin;
    toggle.textContent = u.role === 'admin' ? 'Снять права администратора' : 'Сделать администратором';

    get('admin-user-balance').textContent = num(u.balance);
    get('admin-user-balance-unit').textContent = app.coinWord(u.balance);
    const player = u.role === 'user';
    get('admin-balance-form').hidden = !player;
    get('admin-balance-locked').hidden = player;
    renderBan(u);
    renderInventory(data.inventory);

    const fill = (id, list, render, empty) => {
      const tbody = get(id);
      if (list.items.length) tbody.replaceChildren(...list.items.map(render));
      else emptyRow(tbody, empty);
    };
    fill('admin-user-transactions', data.transactions, t => transactionRow(t, false), 'Операций нет.');
    fill('admin-user-bets', data.bets, b => betRow(b, false), 'Ставок нет.');
    fill('admin-user-actions', data.actions, a => actionRow(a, false), 'Администраторы ничего не меняли.');
    get('admin-user-transactions-all').href = '#admin/transactions?user=' + u.id;
    get('admin-user-transactions-all').hidden = !data.transactions.hasMore;
    get('admin-user-bets-all').href = '#admin/bets?user=' + u.id;
    get('admin-user-bets-all').hidden = !data.bets.hasMore;

    for (const id of ['admin-user-body', 'admin-user-inventory-card', 'admin-user-transactions-card', 'admin-user-bets-card', 'admin-user-actions-card']) get(id).hidden = false;
  }

  // -------------------------------------------------------------------------
  // Бан: только обычным игрокам; срок в днях или навсегда, причина необязательна.
  // -------------------------------------------------------------------------
  function banText(ban) {
    if (!ban) return 'Игрок не заблокирован.';
    const term = ban.until ? 'до ' + date(ban.until) : 'навсегда';
    const reason = ban.reason ? ' Причина: ' + ban.reason + '.' : ' Причина не указана.';
    if (!ban.active) return 'Срок бана истёк ' + date(ban.until) + '.' + reason;
    return 'Заблокирован ' + term + ' (с ' + date(ban.at) + ').' + reason;
  }

  function renderBan(u) {
    const player = u.role === 'user';
    const active = Boolean(u.ban?.active);
    get('admin-ban-state').textContent = banText(u.ban);
    get('admin-ban-state').dataset.banned = active ? 'true' : 'false';
    get('admin-ban-form').hidden = !player;
    get('admin-ban-locked').hidden = player;
    get('admin-ban-submit').textContent = active ? 'Изменить срок бана' : 'Заблокировать';
    // «Снять бан» — и для истёкшего бана: так запись о нём пропадёт из карточки.
    get('admin-unban-submit').hidden = !u.ban;
  }

  function renderInventory(inventory) {
    const box = get('admin-user-inventory');
    const cards = inventory.items.map(row => {
      const card = window.ScrumDropSkins?.inventoryCard(row) ?? el('article', { className: 'skin-card' }, row.item.name);
      const origin = row.case ? 'из кейса «' + row.case.name + '»' : 'апгрейд или покупка';
      card.append(el('small', { className: 'admin-inventory-meta' }, 'Получен ' + date(row.acquiredAt) + ' · ' + origin + ' · id ' + row.id));
      return card;
    });
    if (!cards.length) box.replaceChildren(el('p', { className: 'admin-note' }, 'Инвентарь пуст.'));
    else box.replaceChildren(...cards);
    const shown = inventory.items.length < inventory.count ? ' · показаны последние ' + num(inventory.items.length) : '';
    get('admin-user-inventory-summary').textContent = inventory.count
      ? num(inventory.count) + ' ' + plural(inventory.count, 'предмет', 'предмета', 'предметов') + ' на ' + app.coins(inventory.value) + shown
      : '';
  }

  get('admin-ban-form').onsubmit = async event => {
    event.preventDefault();
    const user = currentUser;
    if (!user) return;
    const form = event.target;
    const status = get('admin-ban-status');
    const unban = event.submitter?.value === 'unban';
    const reason = get('admin-ban-reason').value.trim();
    const days = get('admin-ban-days').value;
    const question = unban
      ? 'Снять бан с ' + user.username + '?'
      : 'Заблокировать ' + user.username + (days ? ' на ' + days + ' ' + plural(Number(days), 'день', 'дня', 'дней') : ' навсегда') +
        '? Игрок сразу выйдет из аккаунта и не сможет войти, пока бан действует.';
    if (!confirm(question)) return;

    const buttons = form.querySelectorAll('button');
    buttons.forEach(b => { b.disabled = true; });
    status.dataset.state = '';
    status.textContent = unban ? 'Снимаем бан…' : 'Блокируем…';
    try {
      const body = unban ? { reason: reason || null } : { reason: reason || null, days: days ? Number(days) : null };
      const data = await app.api('/admin/users/' + user.id + (unban ? '/unban' : '/ban'), { method: 'POST', body });
      form.reset();
      status.dataset.state = 'ok';
      status.textContent = unban ? 'Бан снят.' : 'Игрок заблокирован.';
      currentUser = data.user;
      renderBan(data.user);
      await openUser(user.id, { keepStatus: true });
    } catch (error) {
      status.dataset.state = 'error';
      status.textContent = error.message;
    } finally {
      buttons.forEach(b => { b.disabled = false; });
    }
  };

  async function openUser(id, { keepStatus = false } = {}) {
    const request = ++userRequest;
    if (!keepStatus || currentUser?.id !== id) {
      currentUser = null;
      pendingAdjust = null;
      get('admin-balance-form').reset();
      get('admin-balance-status').textContent = '';
      get('admin-role-status').textContent = '';
      get('admin-ban-form').reset();
      get('admin-ban-status').textContent = '';
      for (const box of ['admin-user-body', 'admin-user-inventory-card', 'admin-user-transactions-card', 'admin-user-bets-card', 'admin-user-actions-card']) get(box).hidden = true;
      get('admin-user-status').textContent = 'Загружаем игрока…';
    }
    try {
      const data = await app.api('/admin/users/' + id);
      if (request !== userRequest) return;
      showError(null);
      get('admin-user-status').textContent = '';
      renderUser(data);
    } catch (error) {
      if (request !== userRequest) return;
      get('admin-user-status').textContent = '';
      showError(error);
    }
  }

  get('admin-balance-form').onsubmit = async event => {
    event.preventDefault();
    const form = event.target;
    const user = currentUser;
    if (!user) return;
    const amountInput = get('admin-amount');
    const reasonInput = get('admin-reason');
    const status = get('admin-balance-status');
    const value = Number(amountInput.value);
    const reason = reasonInput.value.trim();
    status.dataset.state = 'error';
    if (!Number.isInteger(value) || value <= 0) {
      status.textContent = 'Введите целое число монет больше нуля.';
      amountInput.focus();
      return;
    }
    const debit = event.submitter?.value === 'debit';
    const amount = debit ? -value : value;
    if (debit && user.balance <= 0) {
      status.textContent = 'На балансе игрока 0 монет — списывать нечего.';
      return;
    }
    if (!pendingAdjust || pendingAdjust.userId !== user.id || pendingAdjust.amount !== amount) {
      pendingAdjust = { userId: user.id, amount, requestId: app.uuid() };
    }

    const buttons = form.querySelectorAll('button');
    buttons.forEach(b => { b.disabled = true; });
    status.dataset.state = '';
    status.textContent = debit ? 'Списываем…' : 'Начисляем…';
    try {
      const data = await app.api('/admin/users/' + user.id + '/balance', {
        method: 'POST',
        // Пустая причина уходит как null — в журнале будет NULL.
        body: { amount, reason: reason || null, requestId: pendingAdjust.requestId },
      });
      pendingAdjust = null;
      form.reset();
      status.dataset.state = 'ok';
      // Списание больше баланса сервер урезает до баланса — показываем, сколько списано на самом деле.
      const done = Math.abs(data.transaction?.amount ?? amount);
      status.textContent = (debit ? 'Списано ' : 'Начислено ') + app.coins(done)
        + (debit && done < value ? ' — весь баланс игрока' : '') + '. Баланс игрока: ' + num(data.balance) + '.';
      await openUser(user.id, { keepStatus: true });
    } catch (error) {
      // Ответ сервера окончательный — следующая попытка будет новой операцией.
      if (error.status !== 0) pendingAdjust = null;
      status.dataset.state = 'error';
      status.textContent = error.message;
      if (typeof error.details?.balance === 'number') get('admin-user-balance').textContent = num(error.details.balance);
    } finally {
      buttons.forEach(b => { b.disabled = false; });
    }
  };

  get('admin-role-toggle').onclick = async () => {
    const user = currentUser;
    if (!user) return;
    const role = user.role === 'admin' ? 'user' : 'admin';
    const question = role === 'admin'
      ? 'Выдать игроку «' + user.username + '» права администратора? Он получит доступ к этой панели.'
      : 'Снять с «' + user.username + '» права администратора?';
    if (!window.confirm(question)) return;
    const button = get('admin-role-toggle');
    const status = get('admin-role-status');
    button.disabled = true;
    status.textContent = '';
    try {
      await app.api('/admin/users/' + user.id + '/role', { method: 'PATCH', body: { role } });
      status.textContent = role === 'admin' ? 'Права выданы.' : 'Права сняты.';
      await openUser(user.id, { keepStatus: true });
    } catch (error) {
      status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  };

  // -------------------------------------------------------------------------
  // Резервные копии базы — только главный администратор (сервер проверяет сам: 403 main_admin_only).
  // -------------------------------------------------------------------------
  const TABLE_LABELS = {
    users: 'Игроки', transactions: 'Операции', bets: 'Ставки', case_openings: 'Открытия кейсов',
    inventory_items: 'Инвентарь', admin_actions: 'Журнал администраторов', poker_sessions: 'Покерные сессии',
    poker_hands: 'Раздачи покера', poker_rooms: 'Покерные комнаты', rocket_rounds: 'Раунды «Ракеты»',
    skin_operations: 'Операции со скинами', bonuses: 'Бонусы', cases: 'Кейсы', items: 'Предметы',
    case_items: 'Содержимое кейсов', skin_variants: 'Варианты скинов', games: 'Игры',
  };
  const megabytes = bytes => (bytes / 1024 / 1024).toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + ' МБ';
  let backupMaxMb = 200;
  let restoring = false;

  function showBackupTab(user = app.user) {
    get('admin-backup-tab').hidden = !user?.isMainAdmin;
  }

  async function openBackup() {
    const summary = get('admin-backup-summary');
    summary.textContent = 'Загружаем сведения о базе…';
    try {
      const info = await app.api('/admin/backup');
      backupMaxMb = info.maxUploadMb;
      const total = info.tables.reduce((sum, t) => sum + t.rows, 0);
      const players = info.tables.find(t => t.name === 'users')?.rows ?? 0;
      summary.textContent = 'В базе ' + num(players) + ' ' + plural(players, 'аккаунт', 'аккаунта', 'аккаунтов') +
        ', всего ' + num(total) + ' ' + plural(total, 'запись', 'записи', 'записей') + ' · размер базы ' + megabytes(info.databaseBytes) +
        ' · версия схемы: ' + num(info.migrations.length) + ' ' + plural(info.migrations.length, 'миграция', 'миграции', 'миграций') + '.';
      get('admin-backup-rows').replaceChildren(...info.tables.map(t => row(TABLE_LABELS[t.name] ? TABLE_LABELS[t.name] + ' (' + t.name + ')' : t.name, num(t.rows))));
    } catch (error) {
      summary.textContent = '';
      showError(error);
    }
  }

  /** Ответ с ошибкой: сервер присылает JSON { error: { message } }. */
  async function failure(response) {
    const data = await response.json().catch(() => null);
    if (!data && response.status === 413) {
      return new Error('Файл слишком большой для хостинга: его прокси не пропускает такой объём (413).');
    }
    return new Error(data?.error?.message || 'Ошибка сервера (' + response.status + ')');
  }

  get('admin-backup-download').onclick = async () => {
    const button = get('admin-backup-download');
    const status = get('admin-backup-download-status');
    button.disabled = true;
    status.dataset.state = '';
    status.textContent = 'Готовим копию — для большой базы это может занять минуту…';
    try {
      let response;
      try {
        response = await fetch(app.apiBase + '/admin/backup/download', { credentials: 'include' });
      } catch {
        throw new Error('Сервер недоступен. Проверьте подключение и попробуйте ещё раз.');
      }
      if (!response.ok) throw await failure(response);
      const blob = await response.blob();
      const name = /filename="([^"]+)"/.exec(response.headers.get('Content-Disposition') || '')?.[1] || 'scrumdrop-backup.gz';
      const url = URL.createObjectURL(blob);
      const link = el('a', { href: url, download: name, hidden: true });
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      status.dataset.state = 'ok';
      status.textContent = 'Готово: ' + name + ' (' + megabytes(blob.size) + '). Сохраните файл в надёжном месте.';
    } catch (error) {
      status.dataset.state = 'error';
      status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  };

  get('admin-restore-form').onsubmit = async event => {
    event.preventDefault();
    if (restoring) return;
    const fileInput = get('admin-restore-file');
    const confirmInput = get('admin-restore-confirm');
    const status = get('admin-restore-status');
    const file = fileInput.files?.[0];
    status.dataset.state = 'error';
    if (!file) {
      status.textContent = 'Выберите файл резервной копии.';
      fileInput.focus();
      return;
    }
    if (file.size > backupMaxMb * 1024 * 1024) {
      status.textContent = 'Файл больше ' + backupMaxMb + ' МБ — сервер его не примет (настройка BACKUP_MAX_MB).';
      return;
    }
    if (confirmInput.value.trim().toUpperCase() !== 'ВОССТАНОВИТЬ') {
      status.textContent = 'Введите слово ВОССТАНОВИТЬ — так вы подтверждаете замену всех данных.';
      confirmInput.focus();
      return;
    }

    restoring = true;
    const button = get('admin-restore-submit');
    button.disabled = true;
    status.dataset.state = '';
    status.textContent = 'Загружаем и восстанавливаем — не закрывайте страницу…';
    try {
      let response;
      try {
        response = await fetch(app.apiBase + '/admin/backup/restore?confirm=restore', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: file,
        });
      } catch {
        throw new Error('Связь прервалась. Если восстановление успело пройти, на сайт придётся войти заново.');
      }
      if (!response.ok) throw await failure(response);
      const result = await response.json();
      const total = result.tables.reduce((sum, t) => sum + t.rows, 0);
      status.dataset.state = 'ok';
      status.textContent = 'База восстановлена из копии от ' + date(result.createdAt) + ': ' + num(total) + ' ' +
        plural(total, 'запись', 'записи', 'записей') + '. Все входы закрыты — сейчас откроется вход на сайт.';
      setTimeout(() => {
        location.hash = '#login';
        location.reload();
      }, 3000);
    } catch (error) {
      status.dataset.state = 'error';
      status.textContent = error.message + ' Текущие данные не изменились.';
      button.disabled = false;
      restoring = false;
    }
  };

  // -------------------------------------------------------------------------
  // Маршруты: #admin, #admin/users, #admin/users/42, #admin/transactions?user=42, …
  // -------------------------------------------------------------------------
  function parseHash(hash) {
    const [path, search = ''] = hash.slice(1).split('?');
    const parts = path.split('/');
    const params = new URLSearchParams(search);
    const userParam = params.get('user');
    const userId = /^\d{1,15}$/.test(userParam || '') ? userParam : '';
    if (parts[1] === 'users' && /^\d{1,15}$/.test(parts[2] || '')) return { view: 'user', id: Number(parts[2]) };
    if (['users', 'transactions', 'bets', 'actions'].includes(parts[1])) return { view: parts[1], userId };
    if (parts[1] === 'backup' && app.user?.isMainAdmin) return { view: 'backup' };
    return { view: 'overview' };
  }

  function route(hash) {
    const { view, id, userId } = parseHash(hash);
    showError(null);
    showBackupTab();
    for (const node of document.querySelectorAll('#admin .admin-view')) node.hidden = node.id !== 'admin-' + view;
    const tab = view === 'user' ? 'users' : view;
    for (const link of document.querySelectorAll('.admin-tabs a')) {
      const target = parseHash(link.hash).view;
      if (target === tab) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    document.title = 'ScrumDrop — ' + VIEW_TITLES[view] + ' · Админ-панель';
    get('admin-title').focus({ preventScroll: true });

    if (view === 'overview') openOverview();
    else if (view === 'users') users.open();
    else if (view === 'user') openUser(id);
    else if (view === 'transactions') { showUserFilter('admin-transactions', userId); transactions.open({ userId }); }
    else if (view === 'bets') {
      showUserFilter('admin-bets', userId);
      if (!gamesLoaded) app.api('/admin/stats').then(s => fillGameFilter(s.games)).catch(() => {});
      bets.open({ userId });
    } else if (view === 'actions') actions.open();
    else if (view === 'backup') openBackup();
  }

  // Вышли из аккаунта или сменили пользователя — забываем открытого игрока.
  document.addEventListener('scrumdrop:user', event => {
    showBackupTab(event.detail);
    if (!event.detail || event.detail.role !== 'admin') {
      currentUser = null;
      pendingAdjust = null;
    }
  });

  window.ScrumDropAdmin = Object.freeze({ route });
})();
