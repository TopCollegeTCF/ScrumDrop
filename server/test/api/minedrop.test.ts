import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { simulateMine } from '../../../shared/games/mine-engine.mjs';
import { ledgerMismatches, Player, registered, useTestServer } from '../support/harness.ts';

useTestServer();

test('шахта: серверный результат, повтор броска и история кошелька', async () => {
  const request = { aim: 3.5, requestId: randomUUID() };
  assert.equal((await new Player().post('/minedrop/throw', request)).status, 401);
  const { player } = await registered();
  assert.equal((await player.post('/minedrop/throw', request)).status, 402);
  await player.post('/wallet/top-up', { amount: 500, requestId: randomUUID() });
  const replies = await Promise.all([player.post('/minedrop/throw', request), player.post('/minedrop/throw', request)]);
  assert.deepEqual(replies.map(r => r.status).sort(), [200, 201]);
  const { seed, aim, payout, balance } = replies[0]!.data;
  assert.equal(replies[1]!.data.seed, seed);
  assert.equal(payout, simulateMine(seed, aim));
  assert.equal(balance, 100 + payout);
  const { data } = await player.get('/me/game-history');
  assert.equal(data.games.length, 1);
  assert.equal(data.games[0].code, 'minedrop');
  assert.equal(data.games[0].payout, payout);
  assert.equal(await ledgerMismatches(), 0);
});
