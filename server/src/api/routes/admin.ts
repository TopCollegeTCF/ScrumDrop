// Админ-панель: наблюдение за игроками, пополнениями и играми, ручное изменение баланса,
// бан и роли. Все методы требуют роли admin; логика — в application/admin.

import { Router } from 'express';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import { assertAdmin } from '../../application/admin/access.ts';
import { BET_STATUSES, TRANSACTION_TYPES, listActions, listBets, listTransactions } from '../../application/admin/feeds.ts';
import { adjustBalance, banUser, changeRole, unbanUser } from '../../application/admin/moderation.ts';
import { USER_SORT_KEYS, getUserCard, listUsers } from '../../application/admin/players.ts';
import { getAdminStats } from '../../application/admin/stats.ts';
import { config } from '../../core/config.ts';
import { AppError } from '../../core/errors.ts';
import { parse, requestIdSchema } from '../../core/validation.ts';
import { auth } from '../middleware/session.ts';
import { backupRouter } from './backup.ts';

export const adminRouter = Router();

/** Пропускает только администраторов: гость — 401, обычный игрок — 403. */
export const requireAdmin: RequestHandler = async (_req, res, next) => {
  await assertAdmin(auth(res).userId);
  next();
};

adminRouter.use(requireAdmin);
// Резервные копии базы — только главному администратору (проверка внутри backupRouter).
adminRouter.use('/backup', backupRouter);

// ---------------------------------------------------------------------------
// Параметры запросов
// ---------------------------------------------------------------------------

/** Пустой параметр в адресе (?type=) — то же, что его отсутствие. */
const blankToUndefined = (value: unknown) => (value === '' ? undefined : value);
const optional = <T extends z.ZodType>(schema: T) => z.preprocess(blankToUndefined, schema.optional());

const page = {
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
};
const idSchema = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

const usersQuery = z.object({
  q: optional(z.string().trim().max(100)),
  role: optional(z.enum(['user', 'admin'], { error: 'Роль — user или admin' })),
  status: optional(z.enum(['banned', 'active'], { error: 'Статус — banned или active' })),
  sort: optional(z.enum(USER_SORT_KEYS, { error: 'Неизвестная сортировка' })),
  ...page,
});

const transactionsQuery = z.object({
  type: optional(z.enum(TRANSACTION_TYPES, { error: 'Неизвестный тип операции' })),
  userId: optional(idSchema),
  ...page,
});

const betsQuery = z.object({
  game: optional(z.string().trim().regex(/^[a-z0-9_]{1,40}$/, 'Неизвестная игра')),
  status: optional(z.enum(BET_STATUSES, { error: 'Неизвестный статус ставки' })),
  userId: optional(idSchema),
  ...page,
});

const actionsQuery = z.object({ userId: optional(idSchema), ...page });

const balanceSchema = z.object({
  amount: z
    .number({ error: 'Укажите сумму' })
    .int('Сумма — целое число монет')
    .refine((amount) => amount !== 0, 'Сумма не может быть нулевой')
    .refine((amount) => Number.isSafeInteger(amount), 'Слишком большая сумма')
    // Ограничение действует только на начисление: списывать можно сколько угодно (см. ниже).
    .refine(
      (amount) => amount < 0 || amount <= config.adminAdjustMax,
      `За одну операцию можно начислить не больше ${config.adminAdjustMax} монет`,
    ),
  // Причина необязательна: пустая строка, null или отсутствие поля — в журнал пишется NULL.
  reason: z.preprocess(
    (value) => (value == null || (typeof value === 'string' && value.trim() === '') ? undefined : value),
    z.string({ error: 'Причина — строка' }).trim().max(200, 'Причина — не длиннее 200 символов').optional(),
  ),
  requestId: requestIdSchema,
});

const roleSchema = z.object({
  role: z.enum(['user', 'admin'], { error: 'Роль — user или admin' }),
  reason: optional(z.string().trim().min(1).max(200, 'Причина — не длиннее 200 символов')),
});

/** Пустая причина (нет поля, null, пробелы) — NULL в журнале. */
const optionalReason = z.preprocess(
  (value) => (value == null || (typeof value === 'string' && value.trim() === '') ? undefined : value),
  z.string({ error: 'Причина — строка' }).trim().max(200, 'Причина — не длиннее 200 символов').optional(),
);

const banSchema = z.object({
  reason: optionalReason,
  // Срок в днях; null или нет поля — навсегда.
  days: z
    .number({ error: 'Срок — число дней' })
    .int('Срок — целое число дней')
    .min(1, 'Срок — от 1 до 3650 дней')
    .max(3650, 'Срок — от 1 до 3650 дней')
    .nullable()
    .optional(),
});

const unbanSchema = z.object({ reason: optionalReason });

function userIdParam(raw: unknown): number {
  const parsed = idSchema.safeParse(raw);
  if (!parsed.success) throw new AppError(404, 'user_not_found', 'Игрок не найден');
  return parsed.data;
}

// ---------------------------------------------------------------------------
// Маршруты
// ---------------------------------------------------------------------------

/** GET /api/admin/stats — сводка: игроки, деньги, игры, кейсы. */
adminRouter.get('/stats', async (_req, res) => {
  res.json(await getAdminStats());
});

/** GET /api/admin/users?q=&role=&status=&sort=&limit=&offset= — список игроков с поиском. */
adminRouter.get('/users', async (req, res) => {
  res.json(await listUsers(parse(usersQuery, req.query)));
});

/** GET /api/admin/users/:id — карточка игрока с последними операциями, ставками, действиями админов и инвентарём. */
adminRouter.get('/users/:id', async (req, res) => {
  res.json(await getUserCard(userIdParam(req.params.id)));
});

/** POST /api/admin/users/:id/balance — начислить (amount > 0) или списать (amount < 0) монеты. */
adminRouter.post('/users/:id/balance', async (req, res) => {
  const { userId: adminId } = auth(res);
  const userId = userIdParam(req.params.id);
  const result = await adjustBalance(adminId, userId, parse(balanceSchema, req.body));
  res.status(result.repeated ? 200 : 201).json(result);
});

/** POST /api/admin/users/:id/ban — заблокировать навсегда или на days дней. */
adminRouter.post('/users/:id/ban', async (req, res) => {
  const { userId: adminId } = auth(res);
  const userId = userIdParam(req.params.id);
  res.json({ user: await banUser(adminId, userId, parse(banSchema, req.body)) });
});

/** POST /api/admin/users/:id/unban — снять бан (в том числе уже истёкший временный). */
adminRouter.post('/users/:id/unban', async (req, res) => {
  const { userId: adminId } = auth(res);
  const userId = userIdParam(req.params.id);
  res.json({ user: await unbanUser(adminId, userId, parse(unbanSchema, req.body)) });
});

/** PATCH /api/admin/users/:id/role — выдать или снять права администратора. */
adminRouter.patch('/users/:id/role', async (req, res) => {
  const { userId: adminId } = auth(res);
  const userId = userIdParam(req.params.id);
  res.json(await changeRole(adminId, userId, parse(roleSchema, req.body)));
});

/** GET /api/admin/transactions?type=&userId= — все изменения баланса: пополнения, ставки, корректировки. */
adminRouter.get('/transactions', async (req, res) => {
  res.json(await listTransactions(parse(transactionsQuery, req.query)));
});

/** GET /api/admin/bets?game=&status=&userId= — ставки во всех играх. */
adminRouter.get('/bets', async (req, res) => {
  res.json(await listBets(parse(betsQuery, req.query)));
});

/** GET /api/admin/actions?userId= — журнал действий администраторов. */
adminRouter.get('/actions', async (req, res) => {
  res.json(await listActions(parse(actionsQuery, req.query)));
});
