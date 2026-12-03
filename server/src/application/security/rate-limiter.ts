// Счётчик попыток по ключу (обычно IP) в окне времени.
// Счётчики живут в Redis — лимит общий для всех процессов сервера.
// Если Redis недоступен, используется локальный счётчик процесса.
import { REDIS_KEYS, redisIncrWithTtl } from '../../infrastructure/redis.ts';

export type RateLimitOptions = { windowMs: number; max: number; name: string };
export type RateLimitHit = { allowed: boolean; retryAfterSec: number };

export function createRateLimiter({ windowMs, max, name }: RateLimitOptions) {
  const hits = new Map<string, { count: number; resetAt: number }>();

  return async function hit(key: string): Promise<RateLimitHit> {
    const now = Date.now();
    if (hits.size > 10_000) {
      for (const [k, entry] of hits) if (entry.resetAt <= now) hits.delete(k);
    }

    const bucket = Math.floor(now / windowMs);
    const redisCount = await redisIncrWithTtl(`${REDIS_KEYS.rateLimit}:${name}:${bucket}:${key}`, windowMs);

    let count: number;
    let resetAt: number;
    if (redisCount === null) {
      let entry = hits.get(key);
      if (!entry || entry.resetAt <= now) {
        entry = { count: 0, resetAt: now + windowMs };
        hits.set(key, entry);
      }
      entry.count += 1;
      count = entry.count;
      resetAt = entry.resetAt;
    } else {
      count = redisCount;
      resetAt = (bucket + 1) * windowMs;
    }

    return { allowed: count <= max, retryAfterSec: Math.max(1, Math.ceil((resetAt - now) / 1000)) };
  };
}
