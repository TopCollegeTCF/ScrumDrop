import { randomInt } from 'node:crypto';

export const rocketRules = { betWindowMs: 9000, cooldownMs: 3200, curveMs: 5400, maxMultiplier: 2000 } as const;

export function rollCrashMultiplier() {
  const scale = 1_000_000;
  const draw = randomInt(1, scale + 1);
  return Math.min(rocketRules.maxMultiplier, Math.max(100, Math.floor(97 * scale / draw)));
}

export function timeToMultiplier(multiplier: number) {
  return Math.ceil(rocketRules.curveMs * Math.log(multiplier / 100));
}

export function multiplierAt(elapsedMs: number) {
  return Math.min(rocketRules.maxMultiplier, Math.floor(100 * Math.exp(Math.max(0, elapsedMs) / rocketRules.curveMs)));
}
