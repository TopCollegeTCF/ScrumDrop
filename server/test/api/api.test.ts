// Интеграционные тесты API на настоящем PostgreSQL (временная база, см. harness.ts).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, test } from 'node:test';
import { api, ledgerMismatches, Player, pool, registered, useTestServer } from '../support/harness.ts';

useTestServer();

test('сайт отдаёт ресурсы из HTML, общие движки и старые адреса кейсов', async () => {
  const root = new URL('/', api);
  const page = await fetch(root);
  assert.equal(page.status, 200);
  const html = await page.text();
  const files = [...html.matchAll(/(?:src|href)="([^"#]+)"/g)].map(match => match[1]!);
  assert.ok(files.length > 0);
  files.push('shared/games/mine-engine.mjs', 'shared/games/flight-engine.mjs', 'cases/0.jpg');
  for (const file of files) {
    const response = await fetch(new URL(file, root), { method: 'HEAD' });
    assert.equal(response.status, 200, file);
  }
});

describe('аккаунт', () => {
  test('регистрация: стартовые 100 монет, бонус в журнале и в bonuses, сразу вход', async () => {
    const player = new Player();
    const res = await player.post('/auth/register', {
      username: 'Demo',
      email: 'Demo@Example.com',
      password: 'correct-horse',
    });
    assert.equal(res.status, 201);
    assert.equal(res.data.user.username, 'Demo');
    assert.equal(res.data.user.email, 'demo@example.com');
    assert.equal(res.data.user.displayName, 'Demo');
    assert.equal(res.data.user.balance, 100);
    assert.deepEqual(res.data.user.stats, { opened: 0, uniqueItems: 0 });
    assert.match(player.cookie, /^sd_session=/);

    const session = await player.get('/auth/session');
    assert.equal(session.data.user.username, 'Demo');

    const { rows } = await pool.query(
      `SELECT t.type, t.amount, t.balance_after, b.bonus_type
         FROM users u JOIN transactions t ON t.user_id = u.id JOIN bonuses b ON b.user_id = u.id
        WHERE u.username = 'Demo'`,
    );
    assert.deepEqual(rows, [{ type: 'signup_bonus', amount: 100, balance_after: 100, bonus_type: 'signup_bonus' }]);
  });

  test('логин и почта уникальны без учёта регистра', async () => {
    const player = new Player();
    const sameName = await player.post('/auth/register', {
      username: 'demo',
      email: 'other@example.com',
      password: 'correct-horse',
    });
    assert.equal(sameName.status, 409);
    assert.equal(sameName.data.error.code, 'username_taken');

    const sameEmail = await player.post('/auth/register', {
      username: 'other',
      email: 'DEMO@example.com',
      password: 'correct-horse',
    });
    assert.equal(sameEmail.status, 409);
    assert.equal(sameEmail.data.error.code, 'email_taken');
  });

  test('проверка полей регистрации с русскими сообщениями', async () => {
    const player = new Player();
    const short = await player.post('/auth/register', { username: 'ab', email: 'a@b.ru', password: 'correct-horse' });
    assert.equal(short.status, 400);
    assert.equal(short.data.error.details.field, 'username');
    assert.match(short.data.error.message, /Логин/);

    const weak = await player.post('/auth/register', { username: 'abc', email: 'a@b.ru', password: '123' });
    assert.equal(weak.status, 400);
    assert.equal(weak.data.error.details.field, 'password');

    const email = await player.post('/auth/register', { username: 'abc', email: 'не почта', password: 'correct-horse' });
    assert.equal(email.status, 400);
    assert.equal(email.data.error.details.field, 'email');
  });

  test('вход по логину или почте, неверный пароль, выход', async () => {
    const player = new Player();
    const wrong = await player.post('/auth/login', { login: 'demo', password: 'wrong-password' });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.data.error.message, 'Неверный логин или пароль');

    const unknown = await player.post('/auth/login', { login: 'nobody', password: 'wrong-password' });
    assert.equal(unknown.status, 401);

    const byName = await player.post('/auth/login', { login: 'DEMO', password: 'correct-horse' });
    assert.equal(byName.status, 200);
    assert.equal(byName.data.user.username, 'Demo');

    const byEmail = await new Player().post('/auth/login', { login: 'demo@example.com', password: 'correct-horse' });
    assert.equal(byEmail.status, 200);

    assert.equal((await player.post('/auth/logout')).status, 204);
    assert.equal(player.cookie, '');
    assert.equal((await player.get('/auth/session')).data.user, null);
    assert.equal((await player.get('/me')).status, 401);
  });

  test('подделанная cookie не даёт доступа', async () => {
    const player = new Player();
    player.cookie = 'sd_session=forged-token';
    assert.equal((await player.get('/me')).status, 401);
  });

  test('профиль: имя и аватарка сохраняются на сервере', async () => {
    const { player } = await registered();
    const res = await player.patch('/me', { displayName: '  Звёздный игрок ', avatar: 'moon' });
    assert.equal(res.status, 200);
    assert.equal(res.data.user.displayName, 'Звёздный игрок');
    assert.equal(res.data.user.avatar, 'moon');
    assert.equal(res.data.user.avatarImage, 'cases/4.jpg');

    assert.equal((await player.patch('/me', { avatar: 'no_such_case' })).status, 400);
    assert.equal((await player.patch('/me', { displayName: '' })).status, 400);
    assert.equal((await player.patch('/me', {})).status, 400);
  });
});

describe('кейсы', () => {
  test('каталог: разные цены и составы из 5–20 предметов, покрывают все 35', async () => {
    const res = await new Player().get('/cases');
    assert.equal(res.status, 200);
    assert.equal(res.data.cases.length, 10);
    const orbit = res.data.cases[0];
    assert.equal(orbit.code, 'orbit');
    assert.equal(orbit.name, 'Орбита');
    assert.equal(orbit.price, 14);
    assert.equal(orbit.image, 'cases/0.jpg');
    const sizes = [5, 7, 9, 10, 12, 14, 15, 17, 18, 20];
    const codes = new Set<string>();
    for (const [index, box] of res.data.cases.entries()) {
      assert.equal(box.items.length, sizes[index]);
      assert.equal(new Set(box.items.map((item: { code: string }) => item.code)).size, box.items.length);
      if (index > 0) assert.ok(box.price > res.data.cases[index - 1].price);
      for (const item of box.items) codes.add(item.code);
      assert.ok(Math.abs(box.items.reduce((sum: number, item: { chance: number }) => sum + item.chance, 0) - 1) < 1e-10);
    }
    assert.equal(codes.size, 35);
    assert.equal(res.data.cases.at(-1).price, 32_000);
    assert.equal((await new Player().get('/cases/unknown')).status, 404);
  });

  test('гость не может открыть кейс', async () => {
    const res = await new Player().post('/cases/orbit/open', { requestId: randomUUID() });
    assert.equal(res.status, 401);
  });

  test('открытие: списание цены, предмет из этого кейса, запись в инвентаре и истории', async () => {
    const { player } = await registered();
    const requestId = randomUUID();
    const res = await player.post('/cases/orbit/open', { requestId });
    assert.equal(res.status, 201);
    assert.equal(res.data.balance, 86);
    assert.equal(res.data.repeated, false);
    assert.equal(res.data.opening.case.code, 'orbit');
    const box = (await player.get('/cases/orbit')).data.case;
    assert.ok(box.items.some((item: { code: string }) => item.code === res.data.opening.item.code));
    assert.equal(res.data.reelItems.length, box.items.length * 10);
    assert.deepEqual(new Set(res.data.reelItems.map((item: { code: string }) => item.code)),
      new Set(box.items.map((item: { code: string }) => item.code)));
    assert.match(res.data.opening.item.wear, /^(FN|MW|FT|WW|BS)$/);
    assert.equal(typeof res.data.opening.item.starTrack, 'boolean');

    const inventory = await player.get('/inventory');
    assert.equal(inventory.data.items.length, 1);
    assert.equal(inventory.data.items[0].id, res.data.opening.inventoryItemId);
    assert.deepEqual(inventory.data.items[0].item, res.data.opening.item);
    assert.equal(inventory.data.summary[0].count, 1);

    const history = await player.get('/history');
    assert.equal(history.data.openings.length, 1);
    assert.equal(history.data.openings[0].price, 14);
    assert.equal(history.data.openings[0].case.name, 'Орбита');
    assert.deepEqual(history.data.openings[0].item, res.data.opening.item);

    const me = await player.get('/me');
    assert.equal(me.data.user.balance, 86);
    assert.deepEqual(me.data.user.stats, { opened: 1, uniqueItems: 1 });
  });

  test('повтор того же requestId возвращает прежний результат без второго списания', async () => {
    const { player } = await registered();
    const requestId = randomUUID();
    const first = await player.post('/cases/leaf/open', { requestId });
    const again = await player.post('/cases/leaf/open', { requestId });
    assert.equal(first.status, 201);
    assert.equal(again.status, 200);
    assert.equal(again.data.repeated, true);
    assert.equal(again.data.opening.id, first.data.opening.id);
    assert.equal(again.data.opening.item.code, first.data.opening.item.code);
    assert.equal(again.data.balance, 72);
    assert.equal((await player.get('/inventory')).data.items.length, 1);

    const otherCase = await player.post('/cases/orbit/open', { requestId });
    assert.equal(otherCase.status, 409);
  });

  test('параллельный повтор одного requestId — одно списание', async () => {
    const { player } = await registered();
    const requestId = randomUUID();
    const results = await Promise.all([1, 2, 3].map(() => player.post('/cases/orbit/open', { requestId })));
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 200, 201]);
    assert.equal(new Set(results.map((r) => r.data.opening.id)).size, 1);
    assert.equal((await player.get('/me')).data.user.balance, 86);
  });

  test('серия из пяти открывается целиком, повтор не создаёт дубликаты', async () => {
    const { player } = await registered();
    const requestId = randomUUID();
    const order = { requestId, count: 5 };
    assert.equal((await player.post('/cases/leaf/open', { ...order, count: 6 })).status, 400);
    assert.equal((await player.post('/cases/leaf/open', order)).status, 402);
    assert.equal((await player.get('/inventory')).data.items.length, 0);
    assert.equal((await player.get('/me')).data.user.balance, 100);
    await player.post('/wallet/top-up', { amount: 100, requestId: randomUUID() });
    const results = await Promise.all([player.post('/cases/leaf/open', order), player.post('/cases/leaf/open', order)]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 201]);
    assert.deepEqual(results[0]!.data.openings, results[1]!.data.openings);
    assert.equal(results[0]!.data.openings.length, 5);
    assert.equal(results[0]!.data.balance, 60);
    assert.equal((await player.get('/history')).data.openings.length, 5);
    assert.equal((await player.post('/cases/leaf/open', { ...order, count: 2 })).status, 409);
  });

  test('три открытия за 84 оставляют 16, четвёртое отклоняется', async () => {
    const { player } = await registered();
    for (let count = 0; count < 3; count++) {
      assert.equal((await player.post('/cases/leaf/open', { requestId: randomUUID() })).status, 201);
    }
    const fourth = await player.post('/cases/leaf/open', { requestId: randomUUID() });
    assert.equal(fourth.status, 402);
    assert.equal(fourth.data.error.code, 'insufficient_funds');
    assert.equal(fourth.data.error.message, 'Недостаточно монет. Для открытия нужно 28.');
    assert.equal(fourth.data.error.details.balance, 16);

    const history = await player.get('/history');
    assert.equal(history.data.openings.length, 3);
    const inventory = await player.get('/inventory');
    const total = inventory.data.summary.reduce((sum: number, row: { count: number }) => sum + row.count, 0);
    assert.equal(total, 3);
    assert.equal((await player.get('/me')).data.user.balance, 16);
  });

  test('при балансе 14 из двух одновременных открытий проходит одно', async () => {
    const { player, user } = await registered();
    await pool.query(
      `WITH updated AS (UPDATE users SET balance = balance - 86 WHERE id = $1 RETURNING balance)
       INSERT INTO transactions (user_id, type, amount, balance_after)
       SELECT $1, 'admin_adjust', -86, balance FROM updated`,
      [user.id],
    );
    const results = await Promise.all(
      [1, 2].map(() => player.post('/cases/orbit/open', { requestId: randomUUID() })),
    );
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 402]);
    assert.equal((await player.get('/me')).data.user.balance, 0);
    assert.equal((await player.get('/history')).data.openings.length, 1);
  });

  test('история и инвентарь видны только владельцу', async () => {
    const a = await registered('owner');
    const b = await registered('stranger');
    await a.player.post('/cases/orbit/open', { requestId: randomUUID() });
    assert.equal((await b.player.get('/history')).data.openings.length, 0);
    assert.equal((await b.player.get('/inventory')).data.items.length, 0);

    const itemId = (await a.player.get('/inventory')).data.items[0].id;
    assert.equal((await b.player.post(`/inventory/${itemId}/upgrade`)).status, 404);
  });
});

describe('апгрейдер, кошелёк, мини-игра', () => {
  test('закрытый каталог целей: 350 вариантов. Продать можно только свой предмет из кейса', async () => {
    const { player } = await registered();
    const { player: other } = await registered('otherowner');
    assert.equal((await new Player().get('/upgrader/catalog')).status, 401);
    assert.equal((await player.get('/market')).status, 404);
    assert.equal((await player.post('/market/buy', { variantCode: 'slate_bs', requestId: randomUUID() })).status, 404);
    const res = await player.get('/upgrader/catalog');
    assert.equal(res.status, 200);
    const variants: { code: string; variantCode: string; rarity: string; price: number; wear: string; starTrack: boolean }[] = res.data.variants;
    assert.equal(variants.length, 350);
    assert.equal(variants[0]!.price, 5);
    assert.equal(variants.at(-1)!.price, 1_500_000);
    assert.equal(new Set(variants.map(skin => skin.price)).size, 350);
    const skins = new Set(variants.map(skin => skin.code));
    assert.equal(skins.size, 35);
    for (const code of skins) {
      const ten = variants.filter(skin => skin.code === code);
      assert.deepEqual(ten.map(skin => skin.wear), ['BS', 'WW', 'FT', 'MW', 'FN', 'BS', 'WW', 'FT', 'MW', 'FN']);
      assert.equal(ten.filter(skin => skin.starTrack).length, 5);
    }
    const opened = await player.post('/cases/orbit/open', { requestId: randomUUID() });
    assert.equal(opened.status, 201);
    const path = `/inventory/${opened.data.opening.inventoryItemId}/sell`;
    const sell = { requestId: randomUUID() };
    assert.equal((await other.post(path, sell)).status, 404);
    const sold = await player.post(path, sell);
    assert.equal(sold.data.balance, opened.data.balance + opened.data.opening.item.price);
    assert.equal((await player.post(path, sell)).data.repeated, true);
    assert.equal((await player.post(path, { requestId: randomUUID() })).status, 404);
    assert.equal((await player.get('/inventory')).data.items.length, 0);
  });

  test('апгрейдер проверяет выбор и расходует ставку из нескольких предметов один раз', async () => {
    const { player } = await registered();
    const opened = await player.post('/cases/orbit/open', { requestId: randomUUID(), count: 2 });
    assert.equal(opened.status, 201);
    const sourceIds: number[] = opened.data.openings.map((item: { inventoryItemId: number }) => item.inventoryItemId);
    const sum = opened.data.openings.reduce((value: number, item: { item: { price: number } }) => value + item.item.price, 0);
    const { data: { variants } } = await player.get('/upgrader/catalog');
    const target = variants.find((item: { price: number }) => item.price >= sum * 1.5 && item.price <= sum * 2.5);
    assert.ok(target);
    const chance = Math.floor(sum * 9500 / target.price);
    const path = '/upgrader';
    const order = { variantCode: target.variantCode, sourceIds, requestId: randomUUID() };
    assert.equal((await player.post(path, { ...order, sourceIds: [sourceIds[0], sourceIds[0]] })).status, 400);
    assert.equal((await player.post(path, { ...order, variantCode: 'sunfall_fn_st' })).status, 409);
    assert.equal((await player.post(path, { ...order, chanceBps: 10_000 })).data.chanceBps, chance);
    const result = await player.post(path, order);
    assert.equal(result.status, 200);
    assert.equal(result.data.chanceBps, chance);
    assert.equal(result.data.won, result.data.roll < chance);
    assert.equal(result.data.target.variantCode, target.variantCode);
    const repeated = await player.post(path, { ...order, sourceIds: [...sourceIds].reverse() });
    assert.equal(repeated.data.repeated, true);
    assert.equal(repeated.data.roll, result.data.roll);
    assert.equal((await player.post(path, { ...order, requestId: randomUUID() })).status, 404);
    const inventory = (await player.get('/inventory')).data.items;
    assert.ok(inventory.every((row: { id: number }) => !sourceIds.includes(row.id)));
    assert.equal(inventory.length, result.data.won ? 1 : 0);
  });

  test('групповая продажа не продаёт чужие и новые предметы и начисляет монеты один раз', async () => {
    const { player } = await registered();
    const { player: other } = await registered('bulkother');
    const open = (client: Player, count: number) => client.post('/cases/orbit/open', { count, requestId: randomUUID() });
    const batch = await open(player, 4);
    const foreign = await open(other, 1);
    assert.equal(batch.status, 201);
    assert.equal(foreign.status, 201);
    const [first, second, third, fourth] = batch.data.openings;
    const ids = [first.inventoryItemId, second.inventoryItemId];
    const path = '/inventory/sell';

    const invalid = await player.post(path, {
      requestId: randomUUID(), inventoryItemIds: [first.inventoryItemId, foreign.data.opening.inventoryItemId],
    });
    assert.equal(invalid.status, 404);
    assert.equal((await player.get('/inventory')).data.items.length, 4);

    const requestId = randomUUID();
    const [sale, retry] = await Promise.all([
      player.post(path, { requestId, inventoryItemIds: ids }),
      player.post(path, { requestId, inventoryItemIds: [...ids].reverse() }),
    ]);
    assert.equal(sale.status, 200);
    assert.equal(retry.status, 200);
    assert.notEqual(sale.data.repeated, retry.data.repeated);
    assert.deepEqual(sale.data.soldIds, ids);
    assert.equal(sale.data.balance, batch.data.balance + first.item.price + second.item.price);
    assert.equal(retry.data.balance, sale.data.balance);

    const fresh = await open(player, 1);
    assert.equal(fresh.status, 201);
    const all = await player.post(path, { requestId: randomUUID(), throughId: fourth.inventoryItemId });
    assert.equal(all.status, 200);
    assert.deepEqual(all.data.soldIds, [third.inventoryItemId, fourth.inventoryItemId]);
    assert.equal(all.data.price, third.item.price + fourth.item.price);
    assert.equal(all.data.balance, fresh.data.balance + all.data.price);
    const inventory = await player.get('/inventory');
    assert.deepEqual(inventory.data.items.map((row: { id: number }) => row.id), [fresh.data.opening.inventoryItemId]);
    assert.equal((await other.get('/inventory')).data.items.length, 1);
    assert.equal(await ledgerMismatches(), 0);
  });

  test('монеты в апгрейде повышают стоимость ставки и списываются один раз даже при повторе', async () => {
    const { player } = await registered();
    const { data: opened } = await player.post('/cases/orbit/open', { requestId: randomUUID() });
    const sourceIds = [opened.opening.inventoryItemId];
    const fullBalance = opened.balance;
    const stake = opened.opening.item.price + fullBalance;
    const { data: { variants } } = await player.get('/upgrader/catalog');
    const target = variants.find((variant: { price: number }) => {
      const chance = Math.floor(stake * 9500 / variant.price);
      return chance >= 100 && chance < 500;
    });
    assert.ok(target);
    const chance = Math.floor(stake * 9500 / target.price);
    const order = { sourceIds, coinAmount: fullBalance, variantCode: target.variantCode, requestId: randomUUID() };
    const overBalance = await player.post('/upgrader', { ...order, coinAmount: fullBalance + 1 });
    assert.equal(overBalance.status, 402);
    assert.equal(overBalance.data.error.details.balance, fullBalance);
    assert.equal((await player.post('/upgrader', { ...order, sourceIds: [] })).status, 400);
    const attempts = await Promise.all([player.post('/upgrader', order), player.post('/upgrader', order)]);
    for (const attempt of attempts) {
      assert.equal(attempt.status, 200);
      assert.equal(attempt.data.chanceBps, chance);
      assert.equal(attempt.data.coinAmount, fullBalance);
      assert.equal(attempt.data.balance, 0);
    }
    assert.deepEqual(attempts.map(({ data }) => data.repeated).sort(), [false, true]);
    assert.equal(attempts[0]!.data.roll, attempts[1]!.data.roll);
    assert.equal((await player.post('/upgrader', { ...order, coinAmount: fullBalance - 1 })).status, 409);
    const { data: wallet } = await player.get('/wallet');
    assert.deepEqual(wallet.transactions.filter((transaction: { type: string }) => transaction.type === 'skin_upgrade')
      .map((transaction: { amount: number; balanceAfter: number }) => [transaction.amount, transaction.balanceAfter]),
    [[-fullBalance, 0]]);
  });

  test('демо-пополнение: начисление, журнал и защита от повтора', async () => {
    const { player } = await registered();
    const requestId = randomUUID();
    const first = await player.post('/wallet/top-up', { amount: 300, requestId });
    assert.equal(first.status, 201);
    assert.equal(first.data.balance, 400);

    const again = await player.post('/wallet/top-up', { amount: 300, requestId });
    assert.equal(again.status, 200);
    assert.equal(again.data.repeated, true);
    assert.equal(again.data.balance, 400);

    assert.equal((await player.post('/wallet/top-up', { amount: 500, requestId })).status, 409);
    assert.equal((await player.post('/wallet/top-up', { amount: 0, requestId: randomUUID() })).status, 400);
    assert.equal((await player.post('/wallet/top-up', { amount: 1_000_001, requestId: randomUUID() })).status, 400);

    const wallet = await player.get('/wallet');
    assert.equal(wallet.data.balance, 400);
    assert.deepEqual(
      wallet.data.transactions.map((t: { type: string; amount: number }) => [t.type, t.amount]),
      [
        ['top_up', 300],
        ['signup_bonus', 100],
      ],
    );

    // История пополнений: только пополнения, без стартового бонуса.
    const topUps = await player.get('/wallet/top-ups');
    assert.equal(topUps.status, 200);
    assert.deepEqual(
      topUps.data.items.map((t: { source: string; amount: number; balanceAfter: number }) => [t.source, t.amount, t.balanceAfter]),
      [['top_up', 300, 400]],
    );
  });

  test('рекорд реакции сохраняется только если он лучше', async () => {
    const { player } = await registered();
    assert.deepEqual((await player.post('/games/reaction', { timeMs: 320 })).data, {
      timeMs: 320,
      bestMs: 320,
      isRecord: true,
    });
    assert.deepEqual((await player.post('/games/reaction', { timeMs: 400 })).data, {
      timeMs: 400,
      bestMs: 320,
      isRecord: false,
    });
    assert.equal((await player.post('/games/reaction', { timeMs: 'fast' })).status, 400);
    assert.equal((await player.get('/me')).data.user.reactionBestMs, 320);
  });
});

describe('безопасность и целостность', () => {
  test('POST с чужого Origin отклоняется', async () => {
    const { player } = await registered();
    const res = await player.call('POST', '/cases/orbit/open', { requestId: randomUUID() }, { origin: 'https://evil.example' });
    assert.equal(res.status, 403);
  });

  test('cookie сессии HttpOnly и SameSite=Lax, пароль хранится как bcrypt', async () => {
    const player = new Player();
    const res = await player.post('/auth/register', {
      username: 'cookiecheck',
      email: 'cookie@example.com',
      password: 'correct-horse',
    });
    const cookie = res.headers.getSetCookie().join(';');
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Lax/i);
    const { rows } = await pool.query(`SELECT password_hash FROM users WHERE username = 'cookiecheck'`);
    assert.match(rows[0].password_hash, /^\$2[aby]\$/);
    const sessions = await pool.query(`SELECT token_hash FROM sessions`);
    assert.ok(sessions.rows.every((row) => !player.cookie.includes(row.token_hash)));
  });

  test('некорректный JSON и неизвестный метод API', async () => {
    const response = await fetch(`${api}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{oops',
    });
    assert.equal(response.status, 400);
    const body = (await response.json()) as { error: { code: string } };
    assert.equal(body.error.code, 'invalid_json');
    assert.equal((await new Player().get('/nope')).status, 404);
  });

  test('баланс каждого игрока сходится с журналом транзакций', async () => {
    assert.equal(await ledgerMismatches(), 0);
  });
});
