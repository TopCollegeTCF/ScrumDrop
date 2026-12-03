import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { scoreSlotGrid } from '../../src/domain/casino/slots.ts';
import { ledgerMismatches, Player, pool, registered, useTestServer } from '../support/harness.ts';

describe('слоты и ракета', () => {
  useTestServer();

  it('считает пять линий, подставляет Wild и выделяет Scatter для отдельного бонуса', () => {
    const wins = scoreSlotGrid([
      'cherry', 'wild', 'cherry',
      'scatter', 'scatter', 'scatter',
      'wild', 'wild', 'wild',
    ]);
    assert.deepEqual(wins.map(({ line, symbol, multiplier }) => [line, symbol, multiplier]), [
      [0, 'cherry', 240], [2, 'wild', 2500],
    ]);
    assert.equal(scoreSlotGrid(Array(9).fill('lemon')).length, 5);
  });

  it('требует вход, проверяет лимиты и рассчитывает один спин при повторной отправке', async () => {
    const guest = new Player();
    assert.equal((await guest.get('/slots')).status, 401);
    assert.equal((await guest.get('/me/game-history')).status, 401);
    assert.equal((await guest.post('/rocket/bet', {})).status, 401);
    const { player } = await registered('slots');
    const pre = await player.get('/slots');
    assert.equal(pre.data.rules.lines.length, 5);
    assert.equal(pre.data.maxBet, 1_000_000);
    assert.equal((await player.post('/slots/spin', { amount: 9, requestId: randomUUID() })).status, 400);
    assert.equal((await player.post('/slots/spin', { amount: 1_000_001, requestId: randomUUID() })).data.error.code, 'invalid_bet');
    assert.equal((await player.post('/slots/spin', { amount: 1_000_000, requestId: randomUUID() })).data.error.code, 'insufficient_funds');
    const body = { amount: 10, requestId: randomUUID() };
    const attempts = await Promise.all([player.post('/slots/spin', body), player.post('/slots/spin', body)]);
    assert.deepEqual(attempts.map(({ status }) => status).sort(), [200, 201]);
    const [{ data: first }, { data: second }] = attempts;
    assert.deepEqual(first.round, second.round);
    assert.equal(first.balance, 90 + first.round.payout);
    const result = first.round.result;
    assert.equal(result.spins.length, result.bonus ? 4 : 1);
    assert.equal(result.spins.reduce((sum: number, spin: { payout: number }) => sum + spin.payout, 0), first.round.payout);
    const recent = (await player.get('/slots')).data.history;
    assert.equal(recent.length, 1);
    assert.deepEqual(recent[0].grids, result.spins.map((spin: { grid: string[] }) => spin.grid));
    const history = (await player.get('/me/game-history')).data.games;
    assert.equal(history.length, 1);
    assert.deepEqual(history[0], {
      code: 'slots', name: 'Слоты', amount: 10, payout: first.round.payout,
      status: first.round.status, createdAt: first.round.createdAt,
    });
    const { player: other } = await registered('history');
    assert.deepEqual((await other.get('/me/game-history')).data.games, []);
    const rocketRound = (await player.get('/rocket')).data.round.id;
    assert.equal((await player.post('/rocket/bet', { ...body, roundId: rocketRound })).status, 409);
    assert.equal(await ledgerMismatches(), 0);
  });

  async function freshRound() {
    await pool.query(`UPDATE rocket_rounds SET launch_at = clock_timestamp() - interval '62 seconds',
      crash_at = clock_timestamp() - interval '60 seconds' WHERE id = (SELECT max(id) FROM rocket_rounds)`);
    const watcher = new Player();
    await watcher.get('/rocket');
    await pool.query(`UPDATE rocket_rounds SET closed_at = clock_timestamp() - interval '1 second'
      WHERE id = (SELECT max(id) FROM rocket_rounds) AND closed_at IS NOT NULL`);
    const current = (await watcher.get('/rocket')).data.round;
    assert.equal(current.phase, 'betting');
    return current.id as number;
  }

  it('показывает один раунд и реальные ставки всем игрокам, принимает ставку и ручную выплату один раз', async () => {
    const roundId = await freshRound();
    const { player } = await registered('flight');
    const stake = { amount: 30, requestId: randomUUID(), roundId };
    const [a, b] = await Promise.all([player.post('/rocket/bet', stake), player.post('/rocket/bet', stake)]);
    assert.deepEqual([a.status, b.status].sort(), [200, 201]);
    assert.equal(a.data.balance, 70);
    assert.equal(a.data.bet.id, b.data.bet.id);
    assert.equal((await player.post('/rocket/bet', { ...stake, requestId: randomUUID() })).status, 409);
    assert.equal((await player.post('/rocket/cashout', { roundId })).data.error.code, 'rocket_countdown');
    const { player: other, username } = await registered('spectator');
    assert.equal((await other.post('/rocket/cashout', { roundId })).status, 404);
    assert.equal((await other.post('/rocket/bet', { amount: 20, requestId: randomUUID(), roundId })).status, 201);
    const current = await new Player().get('/rocket');
    assert.equal(current.data.round.id, roundId);
    assert.equal(current.data.round.phase, 'betting');
    assert.equal('crashMultiplier' in current.data.round, false);
    assert.equal(current.data.playerCount, 2);
    assert.equal(current.data.totalStaked, 50);
    assert.ok(current.data.players.find((bet: { name: string; amount: number }) => bet.name === username && bet.amount === 20));
    assert.equal((await other.get('/rocket')).data.myBet.amount, 20);
    await pool.query(`UPDATE rocket_rounds SET launch_at = clock_timestamp() - interval '2 seconds',
      crash_at = clock_timestamp() + interval '12 seconds', crash_multiplier = 1500 WHERE id = $1`, [roundId]);
    assert.equal((await other.post('/rocket/bet', { amount: 10, requestId: randomUUID(), roundId })).data.error.code, 'rocket_betting_closed');
    const [first, second] = await Promise.all([
      player.post('/rocket/cashout', { roundId }),
      player.post('/rocket/cashout', { roundId }),
    ]);
    assert.equal(first.data.bet.status, 'won');
    assert.deepEqual(first.data, second.data);
    assert.equal(first.data.bet.payout, Math.floor(30 * first.data.bet.multiplier / 100));
    assert.equal(first.data.balance, 70 + first.data.bet.payout);
    assert.equal(await ledgerMismatches(), 0);
  });

  it('таймер сервера выплачивает автостоп без открытой страницы и сохраняет историю крашей', async () => {
    const roundId = await freshRound();
    const { player } = await registered('autowin');
    const { player: other } = await registered('autolose');
    const stake = { amount: 20, requestId: randomUUID(), roundId };
    const bet = (await player.post('/rocket/bet', { ...stake, autoMultiplier: 140 })).data.bet;
    const losingBet = (await other.post('/rocket/bet', { ...stake, autoMultiplier: 200 })).data.bet;
    await pool.query(`UPDATE rocket_rounds SET launch_at = clock_timestamp() - interval '4 seconds',
      crash_at = clock_timestamp() - interval '100 milliseconds', crash_multiplier = 200 WHERE id = $1`, [roundId]);
    const { startRocketClock } = await import('../../src/application/casino/rocket-room.ts');
    const stop = startRocketClock();
    try {
      let states: { status: string; payout: number }[] = [];
      for (let attempt = 0; attempt < 30; attempt++) {
        ({ rows: states } = await pool.query('SELECT status, payout FROM bets WHERE id IN ($1, $2) ORDER BY id', [bet.id, losingBet.id]));
        if (states.every((state) => state.status !== 'pending')) break;
        await delay(50);
      }
      assert.deepEqual(states, [{ status: 'won', payout: 28 }, { status: 'lost', payout: 0 }]);
    } finally {
      stop();
    }
    const state = (await player.get('/rocket')).data;
    assert.equal(state.round.phase, 'crashed');
    assert.equal(state.rules.explosionMs, 600);
    assert.ok(state.round.nextAt - state.serverNow <= state.rules.explosionMs);
    assert.equal(state.history[0].id, roundId);
    assert.equal(state.history[0].multiplier, 200);
    assert.equal(state.myBet.automatic, true);
    assert.equal(state.balance, 108);
    const rocketHistory = (await player.get('/me/game-history')).data.games;
    assert.equal(rocketHistory[0].code, 'rocket');
    assert.equal(rocketHistory[0].amount, 20);
    assert.equal(rocketHistory[0].payout, 28);
    const result = await other.post('/rocket/cashout', { roundId });
    assert.equal(result.data.bet.status, 'lost');
    assert.equal(result.data.balance, 80);
    await pool.query("UPDATE rocket_rounds SET closed_at = clock_timestamp() - interval '1 second' WHERE id = $1", [roundId]);
    const next = (await new Player().get('/rocket')).data;
    assert.ok(next.round.id > roundId);
    assert.equal(next.round.phase, 'betting');
    assert.equal(next.history[0].id, roundId);
    assert.equal(await ledgerMismatches(), 0);
  });
});
