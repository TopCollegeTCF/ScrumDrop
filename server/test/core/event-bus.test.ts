import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventBus } from '../../src/core/event-bus.ts';

type Events = { ping: { n: number }; other: Record<string, never> };

test('шина событий: подписка, порядок, отписка', async () => {
  const bus = new EventBus<Events>();
  const seen: string[] = [];
  const off = bus.on('ping', ({ n }) => void seen.push(`a${n}`));
  bus.on('ping', async ({ n }) => {
    await new Promise((r) => setTimeout(r, 5));
    seen.push(`b${n}`);
  });
  await bus.emit('ping', { n: 1 });
  assert.deepEqual(seen, ['a1', 'b1']);
  off();
  await bus.emit('ping', { n: 2 });
  assert.deepEqual(seen, ['a1', 'b1', 'b2']);
  assert.equal(bus.listenerCount('other'), 0);
});

test('шина событий: ошибка подписчика не мешает остальным и отправителю', async (t) => {
  const bus = new EventBus<Events>();
  t.mock.method(console, 'error', () => {});
  let reached = false;
  bus.on('ping', () => {
    throw new Error('сломался');
  });
  bus.on('ping', () => {
    reached = true;
  });
  await bus.emit('ping', { n: 1 });
  assert.equal(reached, true);
});
