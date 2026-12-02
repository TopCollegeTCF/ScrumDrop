// Интеграционные тесты админ-панели на настоящем PostgreSQL (временная база, см. harness.ts).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, test } from 'node:test';
import { ledgerMismatches, Player, pool, registered, useTestServer } from './harness.ts';

useTestServer();

/** Администратор — обычный зарегистрированный аккаунт с role = 'admin'. */
async function admin() {
  const account = await registered('admin');
  await pool.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [account.user.id]);
  return account;
}

describe('доступ к админ-панели', () => {
  test('гостю — 401, обычному игроку — 403, администратору — 200', async () => {
    const guest = await new Player().get('/admin/stats');
    assert.equal(guest.status, 401);

    const { player } = await registered();
    const denied = await player.get('/admin/stats');
    assert.equal(denied.status, 403);
    assert.equal(denied.data.error.code, 'admin_only');
    for (const path of ['/admin/users', '/admin/transactions', '/admin/bets', '/admin/actions']) {
      assert.equal((await player.get(path)).status, 403, path);
    }

    const { player: boss } = await admin();
    const stats = await boss.get('/admin/stats');
    assert.equal(stats.status, 200);
    assert.ok(stats.data.users.total >= 2);
    assert.ok(stats.data.users.admins >= 1);
    assert.ok(stats.data.games.some((game: { code: string }) => game.code === 'poker'));
  });

  test('профиль администратора сообщает роль — по ней фронтенд показывает ссылку на панель', async () => {
    const { player } = await admin();
    const session = await player.get('/auth/session');
    assert.equal(session.data.user.role, 'admin');
  });
});

describe('игроки', () => {
  test('поиск по логину, почте и id; % в запросе ищется буквально', async () => {
    const { player: boss } = await admin();
    const { user } = await registered('searchme');

    const byLogin = await boss.get('/admin/users?q=SEARCHME');
    assert.equal(byLogin.status, 200);
    assert.deepEqual(byLogin.data.users.map((u: { id: number }) => u.id), [user.id]);
    assert.equal(byLogin.data.total, 1);

    const byEmail = await boss.get(`/admin/users?q=${encodeURIComponent(user.email)}`);
    assert.equal(byEmail.data.users[0].id, user.id);

    const byId = await boss.get(`/admin/users?q=${user.id}`);
    assert.ok(byId.data.users.some((u: { id: number }) => u.id === user.id));

    const percent = await boss.get('/admin/users?q=%25');
    assert.equal(percent.data.total, 0);

    const admins = await boss.get('/admin/users?role=admin');
    assert.ok(admins.data.users.every((u: { role: string }) => u.role === 'admin'));

    const badSort = await boss.get('/admin/users?sort=password');
    assert.equal(badSort.status, 400);
  });

  test('карточка игрока: баланс, пополнения, сверка с журналом; несуществующий — 404', async () => {
    const { player: boss } = await admin();
    const { player, user } = await registered();
    const topUp = await player.post('/wallet/top-up', { amount: 300, requestId: randomUUID() });
    assert.equal(topUp.status, 201);

    const card = await boss.get(`/admin/users/${user.id}`);
    assert.equal(card.status, 200);
    assert.equal(card.data.user.balance, 400);
    assert.equal(card.data.user.stats.topUpSum, 300);
    assert.equal(card.data.user.stats.topUpCount, 1);
    assert.equal(card.data.user.ledgerOk, true);
    assert.deepEqual(card.data.transactions.items.map((t: { type: string }) => t.type), ['top_up', 'signup_bonus']);

    assert.equal((await boss.get('/admin/users/999999999')).status, 404);
    assert.equal((await boss.get('/admin/users/abc')).status, 404);
  });
});

describe('изменение баланса', () => {
  test('начисление: баланс, журнал, причина и автор в admin_actions, игрок видит операцию', async () => {
    const { player: boss, user: bossUser } = await admin();
    const { player, user } = await registered();

    const res = await boss.post(`/admin/users/${user.id}/balance`, {
      amount: 250,
      reason: '  Компенсация за сбой  ',
      requestId: randomUUID(),
    });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    assert.equal(res.data.balance, 350);
    assert.equal(res.data.repeated, false);
    assert.equal(res.data.transaction.type, 'admin_adjust');
    assert.equal(res.data.transaction.amount, 250);
    assert.deepEqual(res.data.transaction.admin, { username: bossUser.username, reason: 'Компенсация за сбой' });

    const wallet = await player.get('/wallet');
    assert.equal(wallet.data.balance, 350);
    assert.equal(wallet.data.transactions[0].type, 'admin_adjust');

    const { rows } = await pool.query(
      `SELECT admin_id, action, amount, reason, details FROM admin_actions WHERE target_user_id = $1`,
      [user.id],
    );
    assert.deepEqual(rows, [
      {
        admin_id: bossUser.id,
        action: 'balance_adjust',
        amount: 250,
        reason: 'Компенсация за сбой',
        details: { balanceBefore: 100, balanceAfter: 350 },
      },
    ]);
  });

  test('списание: нельзя увести баланс в минус, в пределах баланса — можно', async () => {
    const { player: boss } = await admin();
    const { user } = await registered();

    const tooMuch = await boss.post(`/admin/users/${user.id}/balance`, {
      amount: -101,
      reason: 'Штраф',
      requestId: randomUUID(),
    });
    assert.equal(tooMuch.status, 409);
    assert.equal(tooMuch.data.error.code, 'balance_would_be_negative');
    assert.equal(tooMuch.data.error.details.balance, 100);

    const ok = await boss.post(`/admin/users/${user.id}/balance`, {
      amount: -100,
      reason: 'Штраф за мультиаккаунт',
      requestId: randomUUID(),
    });
    assert.equal(ok.status, 201);
    assert.equal(ok.data.balance, 0);
  });

  test('повтор того же requestId не меняет баланс второй раз; другой суммой — 409', async () => {
    const { player: boss } = await admin();
    const { user } = await registered();
    const body = { amount: 40, reason: 'Подарок', requestId: randomUUID() };

    const [first, second] = await Promise.all([
      boss.post(`/admin/users/${user.id}/balance`, body),
      boss.post(`/admin/users/${user.id}/balance`, body),
    ]);
    assert.deepEqual([first.status, second.status].sort(), [200, 201]);
    assert.equal(first.data.balance, 140);
    assert.equal(second.data.balance, 140);

    const reused = await boss.post(`/admin/users/${user.id}/balance`, { ...body, amount: 41 });
    assert.equal(reused.status, 409);
    assert.equal(reused.data.error.code, 'request_id_reused');

    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM admin_actions WHERE target_user_id = $1`, [
      user.id,
    ]);
    assert.equal(rows[0].n, 1);
  });

  test('проверка суммы и причины', async () => {
    const { player: boss } = await admin();
    const { user } = await registered();
    const send = (body: object) =>
      boss.post(`/admin/users/${user.id}/balance`, { requestId: randomUUID(), reason: 'Причина', amount: 10, ...body });

    for (const [body, field] of [
      [{ amount: 0 }, 'amount'],
      [{ amount: 1.5 }, 'amount'],
      [{ amount: 100_001 }, 'amount'],
      [{ amount: '10' }, 'amount'],
      [{ reason: 'ok' }, 'reason'],
      [{ reason: 'x'.repeat(201) }, 'reason'],
      [{ requestId: 'nope' }, 'requestId'],
    ] as const) {
      const res = await send(body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(res.data.error.details.field, field);
    }
  });

  test('баланс администраторов (в том числе свой) не меняется', async () => {
    const { player: boss, user: bossUser } = await admin();
    const { user: other } = await admin();
    for (const id of [bossUser.id, other.id]) {
      const res = await boss.post(`/admin/users/${id}/balance`, {
        amount: 1000,
        reason: 'Себе премию',
        requestId: randomUUID(),
      });
      assert.equal(res.status, 403);
      assert.equal(res.data.error.code, 'target_not_player');
    }
    const missing = await boss.post('/admin/users/999999999/balance', {
      amount: 10,
      reason: 'Никому',
      requestId: randomUUID(),
    });
    assert.equal(missing.status, 404);
  });

  test('обычный игрок не может менять баланс через API', async () => {
    const { player } = await registered();
    const { user: victim } = await registered();
    const res = await player.post(`/admin/users/${victim.id}/balance`, {
      amount: 1000,
      reason: 'Взлом',
      requestId: randomUUID(),
    });
    assert.equal(res.status, 403);
    const { rows } = await pool.query(`SELECT balance FROM users WHERE id = $1`, [victim.id]);
    assert.equal(rows[0].balance, 100);
  });
});

describe('роли и журналы', () => {
  test('выдача и снятие прав действуют сразу; свою роль менять нельзя', async () => {
    const { player: boss, user: bossUser } = await admin();
    const { player, user } = await registered();

    const own = await boss.patch(`/admin/users/${bossUser.id}/role`, { role: 'user' });
    assert.equal(own.status, 409);
    assert.equal(own.data.error.code, 'own_role');

    const promoted = await boss.patch(`/admin/users/${user.id}/role`, { role: 'admin' });
    assert.equal(promoted.status, 200);
    assert.equal(promoted.data.changed, true);
    assert.equal(promoted.data.user.role, 'admin');
    assert.equal((await player.get('/admin/stats')).status, 200);

    const again = await boss.patch(`/admin/users/${user.id}/role`, { role: 'admin' });
    assert.equal(again.data.changed, false);

    const demoted = await boss.patch(`/admin/users/${user.id}/role`, { role: 'user', reason: 'Стажировка закончилась' });
    assert.equal(demoted.data.user.role, 'user');
    assert.equal((await player.get('/admin/stats')).status, 403);

    const bad = await boss.patch(`/admin/users/${user.id}/role`, { role: 'superadmin' });
    assert.equal(bad.status, 400);

    const log = await boss.get(`/admin/actions?userId=${user.id}`);
    assert.deepEqual(
      log.data.items.map((a: { action: string; details: { to: string }; admin: { id: number } }) => [
        a.action,
        a.details.to,
        a.admin.id,
      ]),
      [
        ['role_change', 'user', bossUser.id],
        ['role_change', 'admin', bossUser.id],
      ],
    );
    assert.equal(log.data.items[0].reason, 'Стажировка закончилась');
  });

  test('ленты операций, ставок и действий с фильтрами и «показать ещё»', async () => {
    const { player: boss } = await admin();
    const { player, user } = await registered();
    await player.post('/wallet/top-up', { amount: 100, requestId: randomUUID() });
    for (const amount of [5, 6, 7]) {
      await boss.post(`/admin/users/${user.id}/balance`, { amount, reason: 'Серия', requestId: randomUUID() });
    }

    const adjustments = await boss.get(`/admin/transactions?type=admin_adjust&userId=${user.id}&limit=2`);
    assert.equal(adjustments.status, 200);
    assert.deepEqual(adjustments.data.items.map((t: { amount: number }) => t.amount), [7, 6]);
    assert.equal(adjustments.data.hasMore, true);
    const rest = await boss.get(`/admin/transactions?type=admin_adjust&userId=${user.id}&limit=2&offset=2`);
    assert.deepEqual(rest.data.items.map((t: { amount: number }) => t.amount), [5]);
    assert.equal(rest.data.hasMore, false);

    const topUps = await boss.get('/admin/transactions?type=top_up');
    assert.ok(topUps.data.items.every((t: { type: string }) => t.type === 'top_up'));
    assert.ok(topUps.data.items.some((t: { user: { id: number } }) => t.user.id === user.id));

    // Пустые параметры — как их отсутствие (так отправляет форма фильтра).
    assert.equal((await boss.get('/admin/transactions?type=&userId=')).status, 200);
    assert.equal((await boss.get('/admin/transactions?type=steal')).status, 400);

    const bets = await boss.get(`/admin/bets?userId=${user.id}&status=won`);
    assert.equal(bets.status, 200);
    assert.deepEqual(bets.data.items, []);

    const stats = await boss.get('/admin/stats');
    assert.ok(stats.data.adminAdjust.credited >= 18);
    assert.ok(stats.data.topUps.sum >= 100);
  });

  test('после всех операций баланс каждого игрока сходится с журналом', async () => {
    assert.equal(await ledgerMismatches(), 0);
  });
});

describe('администраторы без консоли: ADMIN_USERS и admins.txt', () => {
  test('права получают только аккаунты, существовавшие на момент применения; действие в журнале', async () => {
    // Динамический импорт: конфиг сервера должен увидеть адрес временной базы (см. harness.ts).
    const { grantConfiguredAdmins, parseAdminList } = await import('../src/admins.ts');
    assert.deepEqual(parseAdminList('# админы\n Alice , bob@x.ru\n\nALICE # повтор\r\ncarol'), ['alice', 'bob@x.ru', 'carol']);

    const { player, user } = await registered('owner');
    const { user: boss } = await admin();
    const appliedAt = new Date();
    // Зарегистрировался после того, как список применён, — прав не получит.
    const late = new Player();
    await late.post('/auth/register', { username: 'later-one', email: 'later-one@example.com', password: 'correct-horse' });

    const result = await grantConfiguredAdmins(
      pool,
      [` ${user.username.toUpperCase()} `, boss.email, 'nobody-yet', 'later-one'],
      appliedAt,
      'Тест',
    );
    assert.deepEqual(result, { granted: [user.username], already: [boss.username], tooNew: ['later-one'], missing: ['nobody-yet'] });
    assert.equal((await player.get('/admin/stats')).status, 200, 'права действуют сразу, без повторного входа');
    assert.equal((await late.get('/admin/stats')).status, 403);

    const { rows } = await pool.query(`SELECT admin_id, action, reason, details FROM admin_actions WHERE target_user_id = $1`, [
      user.id,
    ]);
    assert.deepEqual(rows, [{ admin_id: null, action: 'role_change', reason: 'Тест', details: { from: 'user', to: 'admin' } }]);

    // Повторное применение ничего не меняет и не пишет в журнал второй раз.
    const again = await grantConfiguredAdmins(pool, [user.username], new Date(), 'Тест');
    assert.deepEqual(again, { granted: [], already: [user.username], tooNew: [], missing: [] });
  });

  test('admins.txt: файл применяется без перезапуска, итог — в admins-status.txt', async () => {
    const { mkdtemp, readFile, writeFile, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const path = await import('node:path');
    const { watchAdminsFile } = await import('../src/admins.ts');
    const dir = await mkdtemp(path.join(tmpdir(), 'scrumdrop-admins-'));
    const file = path.join(dir, 'admins.txt');
    const logs: string[] = [];
    const stop = watchAdminsFile(file, 50, (line) => logs.push(line));
    try {
      const { player, user } = await registered('fileowner');
      assert.equal((await player.get('/admin/stats')).status, 403);
      await writeFile(file, `# администраторы\n${user.username}\nghost-user\n`);
      for (let i = 0; i < 60 && (await player.get('/admin/stats')).status !== 200; i++) await new Promise((r) => setTimeout(r, 50));
      assert.equal((await player.get('/admin/stats')).status, 200);
      const status = await readFile(path.join(dir, 'admins-status.txt'), 'utf8');
      assert.match(status, new RegExp(`выданы — ${user.username}`));
      assert.match(status, /не найдены — ghost-user/);
      assert.ok(logs.some((line) => line.includes(user.username)));
    } finally {
      stop();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('администратор из секретов ADMIN_USERNAME, ADMIN_EMAIL, ADMIN_PASSWORD', () => {
  test('создаёт администратора, повторный старт ничего не меняет, вход — с паролем из секрета', async () => {
    const { ensureSecretAdmin, parseSecretAdmin } = await import('../src/admins.ts');
    const secret = parseSecretAdmin({ username: 'SecretBoss', email: 'Secret.Boss@Example.com', password: 'secret-horse-1' });
    assert.equal(secret.email, 'secret.boss@example.com');

    assert.deepEqual(await ensureSecretAdmin(secret), { status: 'created', username: 'SecretBoss' });
    assert.deepEqual(await ensureSecretAdmin(secret), { status: 'exists', username: 'SecretBoss', passwordUpdated: false });

    const boss = new Player();
    const login = await boss.post('/auth/login', { login: 'secretboss', password: 'secret-horse-1' });
    assert.equal(login.status, 200, JSON.stringify(login.data));
    assert.equal(login.data.user.role, 'admin');
    assert.equal((await boss.get('/admin/stats')).status, 200);

    const { rows } = await pool.query(
      `SELECT a.admin_id, a.action, a.details FROM admin_actions a JOIN users u ON u.id = a.target_user_id
        WHERE u.username = 'SecretBoss'`,
    );
    assert.deepEqual(rows, [{ admin_id: null, action: 'role_change', details: { from: null, to: 'admin', created: true } }]);
    assert.equal(await ledgerMismatches(), 0);
  });

  test('новый ADMIN_PASSWORD заменяет пароль и закрывает прежние входы', async () => {
    const { ensureSecretAdmin } = await import('../src/admins.ts');
    const secret = { username: 'rotating-boss', email: 'rotating-boss@example.com', password: 'first-password' };
    await ensureSecretAdmin(secret);
    const boss = new Player();
    assert.equal((await boss.post('/auth/login', { login: secret.username, password: 'first-password' })).status, 200);

    const rotated = await ensureSecretAdmin({ ...secret, password: 'second-password' });
    assert.deepEqual(rotated, { status: 'exists', username: 'rotating-boss', passwordUpdated: true });
    assert.equal((await boss.get('/admin/stats')).status, 401, 'старая сессия закрыта');
    assert.equal((await new Player().post('/auth/login', { login: secret.username, password: 'first-password' })).status, 401);
    assert.equal((await new Player().post('/auth/login', { login: secret.username, password: 'second-password' })).status, 200);
  });

  test('логин или почта, занятые обычным игроком, прав не дают', async () => {
    const { ensureSecretAdmin } = await import('../src/admins.ts');
    const { player, user } = await registered('squatter');
    const { user: other } = await registered('other');

    const byName = await ensureSecretAdmin({ username: user.username, email: 'fresh-mail@example.com', password: 'whatever-123' });
    assert.deepEqual(byName, { status: 'taken', username: user.username });
    const byMail = await ensureSecretAdmin({ username: 'fresh-login', email: user.email, password: 'whatever-123' });
    assert.deepEqual(byMail, { status: 'taken', username: user.username });
    const mixed = await ensureSecretAdmin({ username: user.username, email: other.email, password: 'whatever-123' });
    assert.equal(mixed.status, 'conflict');

    assert.equal((await player.get('/admin/stats')).status, 403);
    assert.equal((await new Player().post('/auth/login', { login: user.username, password: 'whatever-123' })).status, 401);
  });

  test('неполные или некорректные секреты — понятная ошибка без пароля в тексте', async () => {
    const { parseSecretAdmin } = await import('../src/admins.ts');
    assert.throws(() => parseSecretAdmin({ username: 'boss', email: '', password: '' }), /ADMIN_EMAIL, ADMIN_PASSWORD/);
    assert.throws(() => parseSecretAdmin({ username: 'boss', email: 'boss@example.com', password: 'short' }), /ADMIN_PASSWORD: Пароль/);
    assert.throws(() => parseSecretAdmin({ username: 'b', email: 'boss@example.com', password: 'long-enough' }), /ADMIN_USERNAME/);
    assert.throws(() => parseSecretAdmin({ username: 'boss', email: 'not-mail', password: 'long-enough' }), /ADMIN_EMAIL/);
  });
});
