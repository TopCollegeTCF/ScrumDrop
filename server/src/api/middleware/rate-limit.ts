// Ограничение частоты запросов по IP для Express.
import type { RequestHandler } from 'express';
import { createRateLimiter, type RateLimitOptions } from '../../application/security/rate-limiter.ts';
import { AppError } from '../../core/errors.ts';

export function rateLimit(options: RateLimitOptions): RequestHandler {
  const hit = createRateLimiter(options);
  return async (req, res, next) => {
    const { allowed, retryAfterSec } = await hit(req.ip ?? 'unknown');
    if (!allowed) {
      res.setHeader('Retry-After', String(retryAfterSec));
      throw new AppError(429, 'too_many_requests', 'Слишком много попыток. Попробуйте через несколько минут.');
    }
    next();
  };
}
