import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { simulateFlight } from '../../../shared/games/flight-engine.mjs';
import { ledgerMismatches, registered, useTestServer } from '../support/harness.ts';

useTestServer();

test('Вираж: одно списание за полёт и одна выплата по результату посадки', async () => {
  const { player } = await registered();
  const request = { requestId: randomUUID() };
  assert.equal((await player.post('/flight/start', request)).status, 402);
  await player.post('/wallet/top-up', { amount: 500, requestId: randomUUID() });
  const launch = await player.post('/flight/start', request);
  assert.equal(launch.status, 201);
  assert.equal(launch.data.balance, 300);
  const resumed = await player.post('/flight/start', { requestId: randomUUID() });
  assert.equal(resumed.data.requestId, request.requestId);
  assert.equal(resumed.data.balance, 300);
  const payout = simulateFlight(launch.data.seed);
  const replies = await Promise.all([player.post('/flight/finish', request), player.post('/flight/finish', request)]);
  for (const reply of replies) {
    assert.equal(reply.data.payout, payout);
    assert.equal(reply.data.balance, 300 + payout);
  }
  assert.equal(await ledgerMismatches(), 0);
});
