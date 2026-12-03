// Ответ на ошибки: AppError → JSON с кодом и сообщением, остальное — 500 без подробностей.
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { AppError } from '../../core/errors.ts';

export const notFoundApi: RequestHandler = (req) => {
  throw new AppError(404, 'not_found', `Нет такого метода API: ${req.method} ${req.originalUrl}`);
};

export const errorHandler: ErrorRequestHandler = (error, req, res, next) => {
  if (res.headersSent) return next(error);

  if (error instanceof AppError) {
    res.status(error.status).json({ error: { code: error.code, message: error.message, details: error.details } });
    return;
  }

  const type = (error as { type?: string } | null)?.type;
  if (type === 'entity.parse.failed') {
    res.status(400).json({ error: { code: 'invalid_json', message: 'Тело запроса — некорректный JSON' } });
    return;
  }
  if (type === 'entity.too.large') {
    res.status(413).json({ error: { code: 'payload_too_large', message: 'Слишком большой запрос' } });
    return;
  }

  console.error(`${req.method} ${req.originalUrl}:`, error);
  res.status(500).json({ error: { code: 'internal_error', message: 'Внутренняя ошибка сервера. Попробуйте ещё раз.' } });
};
