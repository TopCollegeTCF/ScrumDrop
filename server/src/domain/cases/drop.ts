// Выбор предмета из кейса с учётом весов. crypto.randomInt — криптостойкий ГСЧ.
import { randomInt } from 'node:crypto';

/** Случайный элемент с вероятностью, пропорциональной его весу. */
export function pickWeighted<T extends { weight: number }>(items: readonly T[]): T {
  const total = items.reduce((sum, item) => sum + item.weight, 0);
  let roll = randomInt(total);
  for (const item of items) {
    if (roll < item.weight) return item;
    roll -= item.weight;
  }
  return items[items.length - 1]!;
}
