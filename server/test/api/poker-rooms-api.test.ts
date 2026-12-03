// Покерные комнаты через HTTP API на настоящем PostgreSQL (временная база, см. harness.ts).
// Игру продвигают запросы: GET комнаты сам делает ходы ботов, автоходы и новые раздачи.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, test } from 'node:test';
import { ledgerMismatches, Player, pool, registered, useTestServer } from '../support/harness.ts';

useTestServer();

/** Правила комнат. Импорт динамический: конфиг сервера должен увидеть адрес временной базы (см. harness.ts). */
const rules = async () => (await import('../../src/domain/poker/room.ts')).ROOM_RULES;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function topUp(player: Player, amount: number) {
  const res = await player.post('/wallet/top-up', { amount, requestId: randomUUID() });
  assert.equal(res.status, 201);
}

async function createRoom(player: Player, body: Record<string, unknown> = {}) {
  const res = await player.post('/poker/rooms', { seats: 4, bots: 1, buyIn: 100, requestId: randomUUID(), ...body });
  assert.equal(res.status, 201, JSON.stringify(res.data));
  return res.data;
}

describe('покерные комнаты: лобби и посадка', () => {
  test('гостю — 401; пустой список, правила и баланс', async () => {
    assert.equal((await new Player().get('/poker/rooms')).status, 401);
    const { player } = await registered();
    const res = await player.get('/poker/rooms');
    assert.equal(res.status, 200);
    assert.equal(res.data.balance, 100);
    assert.equal(res.data.currentRoomId, null);
    const ROOM_RULES = await rules();
    assert.equal(res.data.rules.maxSeats, ROOM_RULES.maxSeats);
    assert.equal(res.data.rules.turnSeconds, ROOM_RULES.turnMs / 1000);
  });

  test('создание: бай-ин списан, владелец на месте 0, боты и пустые места; повтор requestId — без второго списания', async () => {
    const { player, user } = await registered('owner');
    const requestId = randomUUID();
    const body = { name: '  Пятничный  ', seats: 5, bots: 2, buyIn: 60, requestId };
    const res = await player.post('/poker/rooms', body);
    assert.equal(res.status, 201);
    assert.equal(res.data.balance, 40);
    const room = res.data.room;
    assert.equal(room.name, 'Пятничный');
    assert.equal(room.isOwner, true);
    assert.equal(room.ownerId, user.id);
    assert.deepEqual(room.seats.map((s: { kind: string }) => s.kind), ['player', 'bot', 'bot', 'empty', 'empty']);
    assert.equal(room.you.seat, 0);
    assert.equal(room.you.buyIn, 60);

    const again = await player.post('/poker/rooms', body);
    assert.equal(again.status, 200);
    assert.equal(again.data.repeated, true);
    assert.equal(again.data.room.id, room.id);
    const { rows } = await pool.query(
      `SELECT b.amount, b.status, b.bet_data->>'kind' AS kind, s.room_id
         FROM bets b JOIN poker_sessions s ON s.bet_id = b.id WHERE b.user_id = $1`,
      [user.id],
    );
    assert.deepEqual(rows, [{ amount: 60, status: 'pending', kind: 'poker_room', room_id: room.id }]);

    // Пока сидит в комнате — второй стол нельзя, а /poker/state подсказывает комнату.
    const second = await player.post('/poker/rooms', { seats: 2, bots: 1, buyIn: 40, requestId: randomUUID() });
    assert.equal(second.status, 409);
    assert.equal(second.data.error.code, 'already_seated');
    const solo = await player.post('/poker/sit', { buyIn: 40, bots: 1, requestId: randomUUID() });
    assert.equal(solo.status, 409);
    const state = await player.get('/poker/state');
    assert.equal(state.data.roomId, room.id);
    assert.equal(state.data.session, null);
  });

  test('проверка полей создания', async () => {
    const { player } = await registered();
    const ROOM_RULES = await rules();
    const cases: [Record<string, unknown>, string][] = [
      [{ seats: 1 }, 'seats'],
      [{ seats: ROOM_RULES.maxSeats + 1 }, 'seats'],
      [{ seats: 3, bots: 3 }, 'bots'],
      [{ buyIn: 5 }, 'buyIn'],
      [{ name: 'x'.repeat(41) }, 'name'],
    ];
    for (const [patch, field] of cases) {
      const res = await player.post('/poker/rooms', { seats: 4, bots: 1, buyIn: 100, requestId: randomUUID(), ...patch });
      assert.equal(res.status, 400, JSON.stringify(patch));
      assert.equal(res.data.error.details.field, field, JSON.stringify(patch));
    }
    assert.equal((await player.get('/poker/rooms')).data.balance, 100);
  });

  test('зритель видит стол без чужих карт; вход на место, занятое место, список комнат', async () => {
    const owner = await registered();
    const guest = await registered();
    await topUp(guest.player, 200);
    const { room } = await createRoom(owner.player);

    const look = await guest.player.get(`/poker/rooms/${room.id}`);
    assert.equal(look.status, 200);
    assert.equal(look.data.room.you, null);
    assert.equal(look.data.room.isOwner, false);

    const taken = await guest.player.post(`/poker/rooms/${room.id}/join`, { seat: 1, buyIn: 100, requestId: randomUUID() });
    assert.equal(taken.status, 409);
    assert.equal(taken.data.error.code, 'seat_taken');

    const join = await guest.player.post(`/poker/rooms/${room.id}/join`, { seat: 3, buyIn: 150, requestId: randomUUID() });
    assert.equal(join.status, 201, JSON.stringify(join.data));
    assert.equal(join.data.room.you.seat, 3);
    assert.equal(join.data.balance, 150);

    const list = await owner.player.get('/poker/rooms');
    const card = list.data.rooms.find((r: { id: number }) => r.id === room.id);
    assert.deepEqual([card.players, card.bots, card.free], [2, 1, 1]);

    // Чужих карт не видно никому, кроме вскрытия.
    for (const p of [owner.player, guest.player]) {
      const view = (await p.get(`/poker/rooms/${room.id}`)).data.room.view;
      if (view.stage === 'finished') continue;
      for (const seat of view.seats) if (!seat.isYou) assert.ok(seat.cards.every((c: unknown) => c === null));
    }

    assert.equal((await guest.player.get('/poker/rooms/999999')).status, 404);
    assert.equal((await guest.player.get('/poker/rooms/abc')).status, 404);
  });

  test('?since=версия — 204, если ничего не изменилось', async () => {
    const { player } = await registered();
    const { room } = await createRoom(player, { seats: 3, bots: 0 });
    const same = await player.get(`/poker/rooms/${room.id}?since=${room.version}`);
    assert.equal(same.status, 204);
    const old = await player.get(`/poker/rooms/${room.id}?since=0`);
    assert.equal(old.status, 200);
  });
});

describe('покерные комнаты: владелец', () => {
  test('добавить место и бота, убрать бота; не владельцу — 403', async () => {
    const owner = await registered();
    const guest = await registered();
    const { room } = await createRoom(owner.player, { seats: 2, bots: 0 });

    assert.equal((await guest.player.post(`/poker/rooms/${room.id}/seats`)).status, 403);
    const seat = await owner.player.post(`/poker/rooms/${room.id}/seats`);
    assert.equal(seat.status, 200);
    assert.equal(seat.data.room.seats.length, 3);

    const bot = await owner.player.post(`/poker/rooms/${room.id}/bots`, { seat: 2 });
    assert.equal(bot.status, 200);
    assert.equal(bot.data.room.seats[2].kind, 'bot');
    const anySeat = await owner.player.post(`/poker/rooms/${room.id}/bots`, {});
    assert.equal(anySeat.status, 200, 'без номера — на первое свободное место');
    assert.equal(anySeat.data.room.seats[1].kind, 'bot');
    const full = await owner.player.post(`/poker/rooms/${room.id}/bots`, {});
    assert.equal(full.status, 409);
    assert.equal(full.data.error.code, 'room_full');

    const notBot = await owner.player.call('DELETE', `/poker/rooms/${room.id}/bots/0`);
    assert.equal(notBot.status, 404);
    const removed = await owner.player.call('DELETE', `/poker/rooms/${room.id}/bots/2`);
    // Владелец и два бота могут уже начать раздачу — тогда бот уйдёт после неё.
    assert.equal(removed.status, 200);
    const seat2 = removed.data.room.seats[2];
    assert.ok(seat2.kind === 'empty' || (seat2.kind === 'bot' && seat2.leaving));
    assert.equal((await guest.player.call('DELETE', `/poker/rooms/${room.id}/bots/1`)).status, 403);
  });
});

describe('покерные комнаты: игра и деньги', () => {
  test('два человека: раздача начинается сама, ходят по очереди, история и выход', async () => {
    const a = await registered();
    const b = await registered();
    const { room } = await createRoom(a.player, { seats: 2, bots: 0, buyIn: 80 });
    await b.player.post(`/poker/rooms/${room.id}/join`, { buyIn: 60, requestId: randomUUID() });
    await sleep((await rules()).firstHandPauseMs + 300);

    let view = (await a.player.get(`/poker/rooms/${room.id}`)).data.room;
    assert.equal(view.view.handNo, 1);
    assert.ok(view.turn.deadline > Date.now());
    assert.ok(view.view.log.some((line: string) => line.includes(a.user.displayName)), 'в логе имена, а не «Вы»');

    // Не свой ход — 409; ходит тот, у кого есть кнопки.
    const players = [a.player, b.player];
    for (let step = 0; step < 20; step++) {
      const views = await Promise.all(players.map((p) => p.get(`/poker/rooms/${room.id}`)));
      if (views[0]!.data.room.view.stage === 'finished') break;
      const turn = views.findIndex((v) => v.data.room.view.legal);
      assert.ok(turn >= 0);
      const other = players[1 - turn]!;
      const wrong = await other.post(`/poker/rooms/${room.id}/action`, { type: 'check' });
      assert.equal(wrong.status, 409);
      assert.equal(wrong.data.error.code, 'not_your_turn');
      const legal = views[turn]!.data.room.view.legal;
      const res = await players[turn]!.post(`/poker/rooms/${room.id}/action`, { type: legal.canCheck ? 'check' : 'call' });
      assert.equal(res.status, 200, JSON.stringify(res.data));
    }
    view = (await a.player.get(`/poker/rooms/${room.id}`)).data.room;
    assert.equal(view.view.stage, 'finished');
    assert.ok(view.nextHandAt);

    const { rows: hands } = await pool.query(`SELECT user_id FROM poker_hands WHERE result_data->>'roomId' = $1`, [
      String(room.id),
    ]);
    assert.deepEqual(hands.map((h) => h.user_id).sort(), [a.user.id, b.user.id].sort());
    const history = await a.player.get('/me/game-history');
    assert.equal(history.data.games[0].code, 'poker');

    // Между раздачами — фишки возвращаются сразу.
    const left = await b.player.post(`/poker/rooms/${room.id}/leave`);
    assert.equal(left.status, 200);
    assert.equal(left.data.left.pending, false);
    assert.equal(left.data.room.you, null);
    const stack = left.data.left.cashOut;
    assert.equal(left.data.balance, 40 + stack);
    const { rows: bet } = await pool.query(
      `SELECT payout, status, result_data->>'reason' AS reason FROM bets WHERE user_id = $1 ORDER BY id DESC LIMIT 1`,
      [b.user.id],
    );
    assert.deepEqual(bet, [{ payout: stack, status: stack > 0 ? 'won' : 'lost', reason: 'leave' }]);

    // Последний человек ушёл — комната закрыта.
    await a.player.post(`/poker/rooms/${room.id}/leave`);
    const closed = await a.player.get(`/poker/rooms/${room.id}`);
    assert.equal(closed.data.room.closed, true);
    const { rows } = await pool.query(`SELECT status FROM poker_rooms WHERE id = $1`, [room.id]);
    assert.equal(rows[0].status, 'closed');
    const late = await b.player.post(`/poker/rooms/${room.id}/join`, { buyIn: 40, requestId: randomUUID() });
    assert.equal(late.status, 409);
    assert.equal(late.data.error.code, 'room_closed');
  });

  test('уход посреди раздачи: карты сброшены, фишки — после раздачи', async () => {
    const a = await registered();
    const b = await registered();
    const c = await registered();
    const { room } = await createRoom(a.player, { seats: 3, bots: 0, buyIn: 80 });
    await b.player.post(`/poker/rooms/${room.id}/join`, { buyIn: 80, requestId: randomUUID() });
    await c.player.post(`/poker/rooms/${room.id}/join`, { buyIn: 80, requestId: randomUUID() });
    await sleep((await rules()).firstHandPauseMs + 300);
    assert.equal((await c.player.get(`/poker/rooms/${room.id}`)).data.room.view.stage, 'preflop');

    const left = await c.player.post(`/poker/rooms/${room.id}/leave`);
    assert.equal(left.data.left.pending, true);
    assert.equal(left.data.room.you.leaving, true);
    const { rows: pending } = await pool.query(`SELECT status FROM bets WHERE user_id = $1`, [c.user.id]);
    assert.equal(pending[0].status, 'pending');

    // Двое доигрывают раздачу.
    for (let step = 0; step < 20; step++) {
      const views = await Promise.all([a.player, b.player].map((p) => p.get(`/poker/rooms/${room.id}`)));
      if (views[0]!.data.room.view.stage === 'finished') break;
      const turn = views.findIndex((v) => v.data.room.view.legal);
      const legal = views[turn]!.data.room.view.legal;
      await [a.player, b.player][turn]!.post(`/poker/rooms/${room.id}/action`, { type: legal.canCheck ? 'check' : 'call' });
    }
    await a.player.get(`/poker/rooms/${room.id}`);
    const { rows: settled } = await pool.query(`SELECT status, result_data->>'reason' AS reason FROM bets WHERE user_id = $1`, [
      c.user.id,
    ]);
    assert.notEqual(settled[0].status, 'pending');
    assert.equal(settled[0].reason, 'leave');
    assert.equal((await c.player.get('/poker/state')).data.roomId, undefined);
  });

  test('«отойти» и вернуться', async () => {
    const a = await registered();
    const { room } = await createRoom(a.player, { seats: 3, bots: 1 });
    const away = await a.player.post(`/poker/rooms/${room.id}/away`, { away: true });
    assert.equal(away.data.room.you.away, true);
    const back = await a.player.post(`/poker/rooms/${room.id}/away`, { away: false });
    assert.equal(back.data.room.you.away, false);
    assert.equal((await a.player.post(`/poker/rooms/${room.id}/away`, {})).status, 400);
  });

  test('баланс каждого игрока сходится с журналом', async () => {
    assert.equal(await ledgerMismatches(), 0);
  });
});
