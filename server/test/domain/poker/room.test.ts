// Логика покерной комнаты без базы данных: время и случайность задаются явно.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { AppError } from '../../../src/core/errors.ts';
import {
  addBot,
  addSeat,
  advanceRoom,
  canDeal,
  createRoomState,
  leaveRoom,
  playerAct,
  removeBot,
  ROOM_RULES,
  roomSummary,
  roomTableView,
  seatPlayer,
  setAway,
  type RoomEffect,
  type RoomState,
} from '../../../src/domain/poker/room.ts';
import { seeded } from '../../support/poker-helpers.ts';

const player = (userId: number, buyIn = 100) => ({ userId, name: `Игрок ${userId}`, sessionId: userId * 10, betId: userId * 100, buyIn });
const ON = { allowNewHands: true };

/** Комната со своим временем: tick(ms) двигает часы и вызывает advanceRoom. */
function room(state: RoomState, seed = 1) {
  const rnd = seeded(seed);
  let now = 1_000_000;
  const effects: RoomEffect[] = [];
  const tick = (ms = 0) => {
    now += ms;
    advanceRoom(state, now, { ...ON, rand: rnd.float }, effects);
  };
  /** Первый вызов назначает срок раздачи, второй — после паузы — сдаёт карты. */
  const deal = () => {
    tick();
    tick(ROOM_RULES.firstHandPauseMs);
  };
  return { state, effects, tick, deal, now: () => now, rnd };
}

/** Все фишки комнаты: стеки + банк идущей раздачи. */
const chipsOnTable = (s: RoomState) =>
  s.table.seats.reduce((sum, x) => sum + x.stack + (s.table.stage === 'finished' ? 0 : x.totalBet), 0);

const cashouts = (effects: RoomEffect[]) => effects.filter((e) => e.type === 'cashout');

function expectHttp(fn: () => unknown, code: string) {
  assert.throws(fn, (error: unknown) => error instanceof AppError && error.code === code);
}

/** Ходит тот живой игрок, чей ход; если ход бота — ждёт. Возвращает число действий. */
function playUntilFinished(r: ReturnType<typeof room>, choose: (legal: NonNullable<ReturnType<typeof roomTableView>['view']['legal']>) => object) {
  let steps = 0;
  while (r.state.table.stage !== 'finished') {
    const t = r.state.table;
    const slot = r.state.slots[t.toAct]!;
    if (slot.kind === 'player') {
      const legal = roomTableView(r.state, slot.userId).view.legal!;
      playerAct(r.state, slot.userId, choose(legal) as never);
      r.tick();
    } else {
      r.tick(ROOM_RULES.botDelayMs[1]);
    }
    if (++steps > 500) throw new Error('раздача не заканчивается');
  }
  return steps;
}

describe('комната: создание и места', () => {
  test('владелец на месте 0, боты подряд, остальные места пустые', () => {
    const state = createRoomState(player(1), 5, 2);
    assert.deepEqual(state.slots.map((s) => s.kind), ['player', 'bot', 'bot', 'empty', 'empty']);
    assert.equal(state.ownerId, 1);
    assert.deepEqual(state.table.seats.map((s) => s.stack), [100, 100, 100, 0, 0]);
    assert.deepEqual(roomSummary(state), { seats: 5, players: 1, bots: 2, free: 2, handNo: 0, playing: false, names: ['Игрок 1'] });
  });

  test('проверка числа мест и ботов', () => {
    expectHttp(() => createRoomState(player(1), 1, 0), 'invalid_seats');
    expectHttp(() => createRoomState(player(1), ROOM_RULES.maxSeats + 1, 0), 'invalid_seats');
    expectHttp(() => createRoomState(player(1), 3, 3), 'invalid_bots');
  });

  test('добавить место и бота, лимиты, занятые места', () => {
    const state = createRoomState(player(1), 2, 0);
    assert.equal(addSeat(state), 2);
    assert.equal(addBot(state), 1);
    assert.equal(addBot(state, 2), 2);
    expectHttp(() => addBot(state), 'room_full');
    expectHttp(() => seatPlayer(state, player(2)), 'room_full');
    while (state.slots.length < ROOM_RULES.maxSeats) addSeat(state);
    expectHttp(() => addSeat(state), 'max_seats');
    expectHttp(() => seatPlayer(state, player(2), 1), 'seat_taken');
    expectHttp(() => seatPlayer(state, player(1)), 'already_seated');
    // Боты разные: второй бот не повторяет первого.
    const names = state.table.seats.filter((s) => s.isBot).map((s) => s.name);
    assert.equal(new Set(names).size, names.length);
  });
});

describe('комната: ход игры', () => {
  test('первая раздача — после паузы и только с двумя участниками', () => {
    const r = room(createRoomState(player(1), 3, 0));
    r.tick(60_000);
    assert.equal(r.state.table.handNo, 0, 'один человек не играет сам с собой');
    assert.equal(canDeal(r.state), false);
    assert.equal(roomTableView(r.state, 1).waiting, true);

    seatPlayer(r.state, player(2));
    r.tick();
    assert.equal(r.state.table.handNo, 0, 'сначала пауза');
    assert.ok(roomTableView(r.state, 1).nextHandAt);
    r.deal();
    assert.equal(r.state.table.handNo, 1);
    assert.equal(r.state.table.stage, 'preflop');
  });

  test('бот ходит не сразу, а после паузы', () => {
    const r = room(createRoomState(player(1), 2, 1), 3);
    r.deal();
    // Найдём момент, когда ход бота, и проверим, что до паузы он не походил.
    let guard = 0;
    while (r.state.slots[r.state.table.toAct]!.kind !== 'bot' || r.state.table.stage === 'finished') {
      if (r.state.table.stage === 'finished') r.tick(ROOM_RULES.handPauseMs);
      else playerAct(r.state, 1, { type: 'call' }), r.tick();
      if (++guard > 50) throw new Error('ход бота так и не наступил');
    }
    const log = r.state.table.log.length;
    r.tick(ROOM_RULES.botDelayMs[0] - 1);
    assert.equal(r.state.table.log.length, log);
    r.tick(ROOM_RULES.botDelayMs[1]);
    assert.ok(r.state.table.log.length > log);
  });

  test('время на ход вышло: автоматический чек или фолд, после двух пропусков игрок отходит', () => {
    const r = room(createRoomState(player(1), 2, 0));
    seatPlayer(r.state, player(2));
    r.deal();
    const toAct = r.state.slots[r.state.table.toAct]!;
    assert.equal(toAct.kind, 'player');
    const sleeper = toAct.kind === 'player' ? toAct.userId : 0;
    const deadline = roomTableView(r.state, sleeper).turn!.deadline!;
    assert.equal(deadline, r.now() + ROOM_RULES.turnMs);

    // Спящий игрок пропускает ходы, второй отвечает сразу.
    let guard = 0;
    while (!roomTableView(r.state, sleeper).you!.away) {
      const t = r.state.table;
      if (t.stage === 'finished') {
        r.tick(ROOM_RULES.handPauseMs);
        continue;
      }
      const slot = r.state.slots[t.toAct]!;
      if (slot.kind === 'player' && slot.userId === sleeper) r.tick(ROOM_RULES.turnMs);
      else if (slot.kind === 'player') playerAct(r.state, slot.userId, { type: 'call' }), r.tick();
      if (++guard > 100) throw new Error('игрок так и не отошёл');
    }
    assert.ok(r.state.table.log.some((line) => line.includes('не отвечает')));
    // Раздачу доиграли — новых нет: в игре остался один.
    playUntilFinished(r, (l) => ({ type: l.canCheck ? 'check' : 'call' }));
    r.tick(ROOM_RULES.handPauseMs);
    assert.equal(canDeal(r.state), false);
    // Вернулся — игра продолжается.
    setAway(r.state, sleeper, false, r.now());
    r.deal();
    assert.notEqual(r.state.table.stage, 'finished');
  });

  test('зритель не видит карт, игрок видит свои, кнопки — только у того, чей ход', () => {
    const r = room(createRoomState(player(1), 3, 1));
    seatPlayer(r.state, player(2));
    r.deal();
    const spectator = roomTableView(r.state, 99);
    assert.equal(spectator.you, null);
    assert.equal(spectator.view.legal, null);
    for (const seat of spectator.view.seats) assert.ok(seat.cards.every((c) => c === null));

    const one = roomTableView(r.state, 1);
    const mine = one.view.seats[one.you!.seat]!;
    assert.ok(mine.isYou);
    assert.ok(mine.cards.every((c) => c !== null));
    const other = one.view.seats[roomTableView(r.state, 2).you!.seat]!;
    assert.ok(other.cards.every((c) => c === null));

    const toAct = r.state.slots[r.state.table.toAct]!;
    for (const id of [1, 2]) {
      const legal = roomTableView(r.state, id).view.legal;
      assert.equal(legal !== null, toAct.kind === 'player' && toAct.userId === id);
    }
  });

  test('в логе общего стола — имена, а не «Вы»', () => {
    const r = room(createRoomState(player(1), 2, 0));
    seatPlayer(r.state, player(2));
    r.deal();
    assert.ok(r.state.table.log.some((line) => line.includes('Игрок ')));
    assert.ok(!r.state.table.log.some((line) => line.startsWith('Вы')));
  });

  test('севший посреди раздачи получает карты только в следующей', () => {
    const r = room(createRoomState(player(1), 3, 1));
    r.deal();
    assert.equal(r.state.table.handNo, 1);
    const seat = seatPlayer(r.state, player(2));
    assert.equal(r.state.table.seats[seat]!.inHand, false);
    playUntilFinished(r, (l) => ({ type: l.canCheck ? 'check' : 'call' }));
    r.tick(ROOM_RULES.handPauseMs);
    assert.equal(r.state.table.handNo, 2);
    assert.equal(r.state.table.seats[seat]!.inHand, true);
  });
});

describe('комната: деньги', () => {
  test('уход посреди раздачи: фолд сразу, фишки — после раздачи; место освобождается', () => {
    const r = room(createRoomState(player(1), 3, 0), 7);
    seatPlayer(r.state, player(2));
    seatPlayer(r.state, player(3));
    r.deal();

    const pending = leaveRoom(r.state, 3, r.effects);
    assert.equal(pending, true);
    assert.equal(cashouts(r.effects).length, 0);
    const seat3 = r.state.table.seats.findIndex((s) => s.id === 'u3');
    assert.equal(r.state.table.seats[seat3]!.folded, true);
    assert.equal(roomTableView(r.state, 3).you!.leaving, true);

    playUntilFinished(r, (l) => ({ type: l.canCheck ? 'check' : 'call' }));
    r.tick();
    const [out] = cashouts(r.effects);
    assert.equal(out?.type, 'cashout');
    assert.equal(out!.userId, 3);
    assert.equal(out!.reason, 'leave');
    assert.equal(r.state.slots[seat3]!.kind, 'empty');
    // Фишки не появились и не пропали.
    assert.equal(chipsOnTable(r.state) + out!.amount, 300);
  });

  test('уход между раздачами — фишки возвращаются сразу', () => {
    const r = room(createRoomState(player(1), 2, 0));
    seatPlayer(r.state, player(2, 150));
    const effects: RoomEffect[] = [];
    assert.equal(leaveRoom(r.state, 2, effects), false);
    assert.equal(effects.length, 1);
    assert.equal(effects[0]!.type === 'cashout' && effects[0]!.amount, 150);
  });

  test('много раздач двух людей и бота: фишки сходятся, история пишется каждому', () => {
    const r = room(createRoomState(player(1), 3, 0), 11);
    seatPlayer(r.state, player(2));
    seatPlayer(r.state, player(3));
    r.deal();
    const { rnd } = r;
    for (let hand = 0; hand < 25 && r.state.table.stage !== 'finished'; hand++) {
      playUntilFinished(r, (l) => {
        const roll = rnd.float();
        if (l.canRaise && roll < 0.15) return { type: 'raise', amount: l.minRaiseTo };
        if (!l.canCheck && roll < 0.25) return { type: 'fold' };
        return { type: l.canCheck ? 'check' : 'call' };
      });
      const paid = cashouts(r.effects).reduce((sum, e) => sum + e.amount, 0);
      assert.equal(chipsOnTable(r.state) + paid, 300, `раздача ${r.state.table.handNo}`);
      r.tick(ROOM_RULES.handPauseMs);
    }
    const hands = r.effects.filter((e) => e.type === 'hand');
    assert.ok(hands.length >= 2);
    assert.ok(hands.every((e) => e.type === 'hand' && e.record.handNo > 0));
  });

  test('проигравший все фишки встаёт из-за стола с нулём (bust)', () => {
    const r = room(createRoomState(player(1), 2, 0), 5);
    seatPlayer(r.state, player(2));
    r.deal();
    let guard = 0;
    while (!cashouts(r.effects).length) {
      if (r.state.table.stage === 'finished') r.tick(ROOM_RULES.handPauseMs);
      else playUntilFinished(r, (l) => (l.canRaise ? { type: 'allin' } : { type: l.canCheck ? 'check' : 'call' }));
      r.tick();
      if (++guard > 50) throw new Error('никто не проиграл');
    }
    const bust = cashouts(r.effects)[0]!;
    assert.equal(bust.reason, 'bust');
    assert.equal(bust.amount, 0);
    assert.ok(r.state.slots.some((s) => s.kind === 'empty'));
  });

  test('владелец ушёл — права у следующего; ушёл последний человек — комната закрыта', () => {
    const r = room(createRoomState(player(1), 3, 1));
    seatPlayer(r.state, player(2));
    leaveRoom(r.state, 1, r.effects);
    assert.equal(r.state.ownerId, 2);
    leaveRoom(r.state, 2, r.effects);
    assert.equal(r.state.ownerId, null);
    r.tick();
    assert.equal(r.state.closed, true);
    expectHttp(() => seatPlayer(r.state, player(3)), 'room_closed');
  });

  test('убрать бота посреди раздачи: он сбрасывает карты и уходит после неё', () => {
    const r = room(createRoomState(player(1), 3, 2), 2);
    r.deal();
    removeBot(r.state, 2);
    assert.equal(r.state.slots[2]!.kind === 'bot' && r.state.slots[2]!.leaving, true);
    assert.equal(r.state.table.seats[2]!.folded, true);
    playUntilFinished(r, (l) => ({ type: l.canCheck ? 'check' : 'call' }));
    r.tick();
    assert.equal(r.state.slots[2]!.kind, 'empty');
    expectHttp(() => removeBot(r.state, 2), 'bot_not_found');
  });

  test('не свой ход — 409, неверный рейз — 400', () => {
    const r = room(createRoomState(player(1), 2, 0));
    seatPlayer(r.state, player(2));
    r.deal();
    const toAct = r.state.slots[r.state.table.toAct]!;
    const active = toAct.kind === 'player' ? toAct.userId : 0;
    expectHttp(() => playerAct(r.state, active === 1 ? 2 : 1, { type: 'check' }), 'not_your_turn');
    expectHttp(() => playerAct(r.state, active, { type: 'raise', amount: 1 }), 'invalid_move');
    expectHttp(() => playerAct(r.state, 42, { type: 'fold' }), 'not_seated');
  });
});
