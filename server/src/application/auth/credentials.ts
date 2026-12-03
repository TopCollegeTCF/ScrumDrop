// Правила для логина, почты и пароля — общие для регистрации, администраторов из секретов и консоли.
import { z } from 'zod';

export const usernameSchema = z
  .string({ error: 'Укажите логин' })
  .trim()
  .min(3, 'Логин — от 3 до 32 символов')
  .max(32, 'Логин — от 3 до 32 символов')
  .regex(/^[\p{L}\p{N}_.-]+$/u, 'В логине можно использовать буквы, цифры, точку, дефис и подчёркивание');

export const passwordSchema = z
  .string({ error: 'Укажите пароль' })
  .min(8, 'Пароль — минимум 8 символов')
  // bcrypt учитывает только первые 72 байта, длиннее — молча обрезал бы.
  .refine((password) => Buffer.byteLength(password, 'utf8') <= 72, 'Пароль слишком длинный: не больше 72 байт');

export const emailSchema = z
  .string({ error: 'Укажите почту' })
  .trim()
  .toLowerCase()
  .max(254, 'Слишком длинная почта')
  .pipe(z.email('Некорректная почта'));

export const registerSchema = z.object({
  username: usernameSchema,
  email: emailSchema,
  password: passwordSchema,
  displayName: z.string().trim().min(1, 'Введите имя игрока').max(24, 'Имя — не длиннее 24 символов').optional(),
});

export const loginSchema = z.object({
  login: z.string({ error: 'Укажите логин или почту' }).trim().min(1, 'Укажите логин или почту').max(254),
  password: z.string({ error: 'Укажите пароль' }).min(1, 'Укажите пароль').max(1024),
});

export type RegisterInput = z.output<typeof registerSchema>;
export type LoginInput = z.output<typeof loginSchema>;
