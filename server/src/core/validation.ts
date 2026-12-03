// Проверка входных данных схемами zod. Ошибки — по-русски, с именем поля.
import { z } from 'zod';
import { AppError } from './errors.ts';

z.config(z.locales.ru());

/** Проверяет данные схемой zod; при ошибке — 400 с понятным сообщением и именем поля. */
export function parse<T extends z.ZodType>(schema: T, data: unknown): z.output<T> {
  const result = schema.safeParse(data ?? {});
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const field = issue?.path.join('.') || undefined;
  throw new AppError(400, 'validation_error', issue?.message ?? 'Некорректные данные', field ? { field } : undefined);
}

export const requestIdSchema = z.uuid({ error: 'requestId должен быть UUID' });
