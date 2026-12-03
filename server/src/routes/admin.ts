// Админ-панель: наблюдение за игроками, пополнениями и играми, ручное изменение баланса.
// Все методы требуют входа под аккаунтом с ролью admin (users.role). Роль проверяется
// по базе на каждый запрос, поэтому снятие прав действует сразу, без повторного входа.

import { Router } from 'express';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import { config } from '../config.ts';
import { pool, withTransaction } from '../storage/db.ts';
import type { Queryable } from '../storage/db.ts';
import { HttpError, parse, requestIdSchema } from '../http.ts';
import { auth } from '../accounts/session.ts';
import { backupRouter } from './backup.ts';
import { INVENTORY_SELECT, toInventoryItem, type InventoryRow } from './inventory.ts';
import { banActive } from '../accounts/users.ts';

export const adminRouter = Router();

/** Пропускает только администраторов: гость — 401, обычный игрок — 403. */
export const requireAdmin: RequestHandler = async (_req, res, next) => {
  const { userId } = auth(res);
  const { rows } = await pool.query<{ role: string }>(`SELECT role FROM users WHERE id = $1`, [userId]);
  if (rows[0]?.role !== 'admin') {
    throw new HttpError(403, 'admin_only', 'Раздел доступен только администраторам');
  }
  next();
};

adminRouter.use(requireAdmin);
// Резервные копии базы — только главному администратору (проверка внутри backupRouter).
adminRouter.use('/backup', backupRouter);

// ---------------------------------------------------------------------------
// Параметры запросов
// ---------------------------------------------------------------------------

export const TRANSACTION_TYPES = [
  'top_up',
  'admin_adjust',
  'signup_bonus',
  'bonus',
  'bet',
  'win',
  'refund',
  'case_open',
  'skin_buy',
  'skin_sell',
  'skin_upgrade',
] as const;
const BET_STATUSES = ['pending', 'won', 'lost', 'void'] as const;
const USER_SORT_KEYS = ['created', 'balance', 'last_login', 'top_ups'] as const;
const USER_SORTS: Record<(typeof USER_SORT_KEYS)[number], string> = {
  created: 'u.created_at DESC, u.id DESC',
  balance: 'u.balance DESC, u.id DESC',
  last_login: 'u.last_login_at DESC NULLS LAST, u.id DESC',
  top_ups: 'top_up_sum DESC, u.id DESC',
};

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
  if (!parsed.success) throw new HttpError(404, 'user_not_found', 'Игрок не найден');
  return parsed.data;
}

/** Строка для ILIKE: % и _ из запроса ищутся буквально. */
const likePattern = (text: string) => `%${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;

const iso = (date: Date | null) => (date ? date.toISOString() : null);

/** Лента с «Показать ещё»: берём на одну строку больше, чтобы узнать, есть ли продолжение. */
function pageOf<Row, Item>(rows: Row[], limit: number, map: (row: Row) => Item) {
  return { items: rows.slice(0, limit).map(map), hasMore: rows.length > limit };
}

// ---------------------------------------------------------------------------
// Обзор
// ---------------------------------------------------------------------------

/** GET /api/admin/stats — сводка: игроки, деньги, игры, кейсы. */
adminRouter.get('/stats', async (_req, res) => {
  const [summary, games] = await Promise.all([
    pool.query<{
      users_total: number;
      admins: number;
      users_new_24h: number;
      users_active_24h: number;
      players_balance: number;
      top_up_count: number;
      top_up_sum: number;
      top_up_count_24h: number;
      top_up_sum_24h: number;
      top_up_players: number;
      signup_bonus_sum: number;
      admin_credit: number;
      admin_debit: number;
      admin_adjust_count: number;
      openings: number;
      openings_24h: number;
      cases_spent: number;
    }>(
      `SELECT
         (SELECT count(*) FROM users) AS users_total,
         (SELECT count(*) FROM users WHERE role = 'admin') AS admins,
         (SELECT count(*) FROM users WHERE created_at > now() - interval '24 hours') AS users_new_24h,
         (SELECT count(*) FROM users WHERE last_login_at > now() - interval '24 hours') AS users_active_24h,
         (SELECT COALESCE(sum(balance), 0)::bigint FROM users WHERE role = 'user') AS players_balance,
         t.top_up_count, t.top_up_sum, t.top_up_count_24h, t.top_up_sum_24h, t.top_up_players,
         t.signup_bonus_sum, t.admin_credit, t.admin_debit, t.admin_adjust_count,
         o.openings, o.openings_24h, o.cases_spent
       FROM (
         SELECT count(*) FILTER (WHERE type = 'top_up') AS top_up_count,
                COALESCE(sum(amount) FILTER (WHERE type = 'top_up'), 0)::bigint AS top_up_sum,
                count(*) FILTER (WHERE type = 'top_up' AND created_at > now() - interval '24 hours') AS top_up_count_24h,
                COALESCE(sum(amount) FILTER (WHERE type = 'top_up' AND created_at > now() - interval '24 hours'), 0)::bigint
                  AS top_up_sum_24h,
                count(DISTINCT user_id) FILTER (WHERE type = 'top_up') AS top_up_players,
                COALESCE(sum(amount) FILTER (WHERE type = 'signup_bonus'), 0)::bigint AS signup_bonus_sum,
                COALESCE(sum(amount) FILTER (WHERE type = 'admin_adjust' AND amount > 0), 0)::bigint AS admin_credit,
                COALESCE(-sum(amount) FILTER (WHERE type = 'admin_adjust' AND amount < 0), 0)::bigint AS admin_debit,
                count(*) FILTER (WHERE type = 'admin_adjust') AS admin_adjust_count
           FROM transactions
       ) t, (
         SELECT count(*) AS openings,
                count(*) FILTER (WHERE opened_at > now() - interval '24 hours') AS openings_24h,
                COALESCE(sum(price), 0)::bigint AS cases_spent
           FROM case_openings
       ) o`,
    ),
    pool.query<{
      code: string;
      name: string;
      is_active: boolean;
      bets: number;
      bets_24h: number;
      players: number;
      staked: number;
      paid_out: number;
      pending: number;
    }>(
      `SELECT g.code, g.name, g.is_active,
              count(b.id) AS bets,
              count(b.id) FILTER (WHERE b.created_at > now() - interval '24 hours') AS bets_24h,
              count(DISTINCT b.user_id) AS players,
              COALESCE(sum(b.amount) FILTER (WHERE b.status <> 'pending'), 0)::bigint AS staked,
              COALESCE(sum(b.payout) FILTER (WHERE b.status <> 'pending'), 0)::bigint AS paid_out,
              count(b.id) FILTER (WHERE b.status = 'pending') AS pending
         FROM games g
         LEFT JOIN bets b ON b.game_id = g.id
        GROUP BY g.id
        ORDER BY count(b.id) DESC, g.id`,
    ),
  ]);
  const s = summary.rows[0]!;
  res.json({
    users: {
      total: s.users_total,
      admins: s.admins,
      new24h: s.users_new_24h,
      active24h: s.users_active_24h,
      playersBalance: s.players_balance,
    },
    topUps: {
      count: s.top_up_count,
      sum: s.top_up_sum,
      count24h: s.top_up_count_24h,
      sum24h: s.top_up_sum_24h,
      players: s.top_up_players,
    },
    signupBonusSum: s.signup_bonus_sum,
    adminAdjust: { credited: s.admin_credit, debited: s.admin_debit, count: s.admin_adjust_count },
    cases: { openings: s.openings, openings24h: s.openings_24h, spent: s.cases_spent },
    // Только завершённые ставки: staked − paidOut = результат заведения по игре.
    games: games.rows.map((row) => ({
      code: row.code,
      name: row.name,
      isActive: row.is_active,
      bets: row.bets,
      bets24h: row.bets_24h,
      players: row.players,
      staked: row.staked,
      paidOut: row.paid_out,
      pending: row.pending,
    })),
  });
});

// ---------------------------------------------------------------------------
// Игроки
// ---------------------------------------------------------------------------

interface UserListRow {
  id: number;
  username: string;
  email: string;
  display_name: string;
  role: string;
  is_main_admin: boolean;
  banned: boolean;
  balance: number;
  created_at: Date;
  last_login_at: Date | null;
  top_up_sum: number;
  bets: number;
  openings: number;
  total: number;
}

/** GET /api/admin/users?q=&role=&sort=&limit=&offset= — список игроков с поиском. */
adminRouter.get('/users', async (req, res) => {
  const query = parse(usersQuery, req.query);
  const pattern = query.q ? likePattern(query.q) : null;
  const exactId = query.q && /^\d{1,15}$/.test(query.q) ? Number(query.q) : null;
  const { rows } = await pool.query<UserListRow>(
    `SELECT u.id, u.username, u.email, COALESCE(u.display_name, u.username) AS display_name,
            u.role, u.is_main_admin, ${banActive('u')} AS banned, u.balance, u.created_at, u.last_login_at,
            COALESCE(t.total, 0)::bigint AS top_up_sum,
            (SELECT count(*) FROM bets b WHERE b.user_id = u.id) AS bets,
            (SELECT count(*) FROM case_openings o WHERE o.user_id = u.id) AS openings,
            count(*) OVER () AS total
       FROM users u
       LEFT JOIN LATERAL (
         SELECT sum(amount) AS total FROM transactions WHERE user_id = u.id AND type = 'top_up'
       ) t ON true
      WHERE ($1::text IS NULL OR u.username ILIKE $1 OR u.email ILIKE $1 OR u.display_name ILIKE $1
             OR u.id = $2::bigint)
        AND ($3::text IS NULL OR u.role = $3)
        AND ($6::text IS NULL OR ($6 = 'banned') = ${banActive('u')})
      ORDER BY ${USER_SORTS[query.sort ?? 'created']}
      LIMIT $4 OFFSET $5`,
    [pattern, exactId, query.role ?? null, query.limit, query.offset, query.status ?? null],
  );
  res.json({
    total: rows[0]?.total ?? 0,
    users: rows.map((row) => ({
      id: row.id,
      username: row.username,
      email: row.email,
      displayName: row.display_name,
      role: row.role,
      isMainAdmin: row.is_main_admin,
      banned: row.banned,
      balance: row.balance,
      createdAt: iso(row.created_at),
      lastLoginAt: iso(row.last_login_at),
      topUpSum: row.top_up_sum,
      bets: row.bets,
      openings: row.openings,
    })),
  });
});

interface UserDetailRow {
  id: number;
  username: string;
  email: string;
  display_name: string;
  role: string;
  is_main_admin: boolean;
  banned: boolean;
  banned_at: Date | null;
  banned_until: Date | null;
  ban_reason: string | null;
  balance: number;
  created_at: Date;
  last_login_at: Date | null;
  top_up_sum: number;
  top_up_count: number;
  admin_adjust_sum: number;
  signup_bonus_sum: number;
  bets: number;
  staked: number;
  paid_out: number;
  openings: number;
  cases_spent: number;
  items: number;
  active_sessions: number;
  ledger_sum: number;
}

async function loadUserDetail(db: Queryable, userId: number) {
  const { rows } = await db.query<UserDetailRow>(
    `SELECT u.id, u.username, u.email, COALESCE(u.display_name, u.username) AS display_name,
            u.role, u.is_main_admin, ${banActive('u')} AS banned, u.banned_at, u.banned_until, u.ban_reason,
            u.balance, u.created_at, u.last_login_at,
            t.top_up_sum, t.top_up_count, t.admin_adjust_sum, t.signup_bonus_sum, t.ledger_sum,
            b.bets, b.staked, b.paid_out,
            o.openings, o.cases_spent,
            (SELECT count(*) FROM inventory_items ii WHERE ii.user_id = u.id) AS items,
            (SELECT count(*) FROM sessions s WHERE s.user_id = u.id AND s.expires_at > now()) AS active_sessions
       FROM users u,
       LATERAL (
         SELECT COALESCE(sum(amount) FILTER (WHERE type = 'top_up'), 0)::bigint AS top_up_sum,
                count(*) FILTER (WHERE type = 'top_up') AS top_up_count,
                COALESCE(sum(amount) FILTER (WHERE type = 'admin_adjust'), 0)::bigint AS admin_adjust_sum,
                COALESCE(sum(amount) FILTER (WHERE type = 'signup_bonus'), 0)::bigint AS signup_bonus_sum,
                COALESCE(sum(amount), 0)::bigint AS ledger_sum
           FROM transactions WHERE user_id = u.id
       ) t,
       LATERAL (
         SELECT count(*) AS bets,
                COALESCE(sum(amount) FILTER (WHERE status <> 'pending'), 0)::bigint AS staked,
                COALESCE(sum(payout) FILTER (WHERE status <> 'pending'), 0)::bigint AS paid_out
           FROM bets WHERE user_id = u.id
       ) b,
       LATERAL (
         SELECT count(*) AS openings, COALESCE(sum(price), 0)::bigint AS cases_spent
           FROM case_openings WHERE user_id = u.id
       ) o
      WHERE u.id = $1`,
    [userId],
  );
  const row = rows[0];
  if (!row) throw new HttpError(404, 'user_not_found', 'Игрок не найден');
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
    /** Главный администратор: снять с него права нельзя. */
    isMainAdmin: row.is_main_admin,
    /** Последний бан: active — действует ли сейчас (временный мог закончиться). */
    ban: row.banned_at
      ? { active: row.banned, at: iso(row.banned_at), until: iso(row.banned_until), reason: row.ban_reason }
      : null,
    balance: row.balance,
    createdAt: iso(row.created_at),
    lastLoginAt: iso(row.last_login_at),
    activeSessions: row.active_sessions,
    stats: {
      topUpSum: row.top_up_sum,
      topUpCount: row.top_up_count,
      adminAdjustSum: row.admin_adjust_sum,
      signupBonusSum: row.signup_bonus_sum,
      bets: row.bets,
      staked: row.staked,
      paidOut: row.paid_out,
      openings: row.openings,
      casesSpent: row.cases_spent,
      items: row.items,
    },
    // Баланс обязан совпадать с суммой журнала операций; расхождение — повод разбираться.
    ledgerOk: row.ledger_sum === row.balance,
  };
}

/** GET /api/admin/users/:id — карточка игрока с последними операциями, ставками и действиями админов. */
adminRouter.get('/users/:id', async (req, res) => {
  const userId = userIdParam(req.params.id);
  const user = await loadUserDetail(pool, userId);
  const [transactions, bets, actions, inventory] = await Promise.all([
    listTransactions({ userId, limit: 30, offset: 0 }),
    listBets({ userId, limit: 30, offset: 0 }),
    listActions({ userId, limit: 20, offset: 0 }),
    loadInventory(userId),
  ]);
  res.json({ user, transactions, bets, actions, inventory });
});

// ---------------------------------------------------------------------------
// Изменение баланса и роли
// ---------------------------------------------------------------------------

interface TransactionRow {
  id: number;
  user_id: number;
  username: string;
  type: string;
  amount: number;
  balance_after: number;
  created_at: Date;
  case_name: string | null;
  game_code: string | null;
  game_name: string | null;
  admin_reason: string | null;
  admin_username: string | null;
}

const TRANSACTION_SELECT = `
  SELECT t.id, t.user_id, u.username, t.type, t.amount, t.balance_after, t.created_at,
         c.name AS case_name, g.code AS game_code, g.name AS game_name,
         a.reason AS admin_reason, au.username AS admin_username
    FROM transactions t
    JOIN users u ON u.id = t.user_id
    LEFT JOIN case_openings o ON o.id = t.opening_id
    LEFT JOIN cases c ON c.id = o.case_id
    LEFT JOIN bets b ON b.id = t.bet_id
    LEFT JOIN games g ON g.id = b.game_id
    LEFT JOIN admin_actions a ON a.transaction_id = t.id
    LEFT JOIN users au ON au.id = a.admin_id`;

const toTransaction = (row: TransactionRow) => ({
  id: row.id,
  user: { id: row.user_id, username: row.username },
  type: row.type,
  amount: row.amount,
  balanceAfter: row.balance_after,
  createdAt: iso(row.created_at),
  caseName: row.case_name,
  game: row.game_code ? { code: row.game_code, name: row.game_name } : null,
  admin: row.type === 'admin_adjust' ? { username: row.admin_username, reason: row.admin_reason } : null,
});

/**
 * POST /api/admin/users/:id/balance — начислить (amount > 0) или списать (amount < 0) монеты.
 * Только обычным игрокам. Начисление — не больше ADMIN_ADJUST_MAX за раз; списание — любой суммы:
 * если она больше баланса, списывается весь баланс (баланс не уходит в минус), в ответе
 * transaction.amount — сколько списано на самом деле, requested — сколько просили.
 * Причина необязательна (пустая — NULL в журнале).
 * requestId защищает от двойной операции при повторе запроса.
 */
adminRouter.post('/users/:id/balance', async (req, res) => {
  const { userId: adminId } = auth(res);
  const userId = userIdParam(req.params.id);
  const body = parse(balanceSchema, req.body);

  const result = await withTransaction(async (db) => {
    // Блокируем игрока: параллельные операции над его балансом выполнятся по очереди.
    const { rows: targets } = await db.query<{ role: string; balance: number }>(
      `SELECT role, balance FROM users WHERE id = $1 FOR UPDATE`,
      [userId],
    );
    const target = targets[0];
    if (!target) throw new HttpError(404, 'user_not_found', 'Игрок не найден');
    if (target.role !== 'user') {
      throw new HttpError(403, 'target_not_player', 'Баланс можно менять только обычным игрокам, не администраторам');
    }

    const { rows: existing } = await db.query<TransactionRow>(
      `${TRANSACTION_SELECT} WHERE t.user_id = $1 AND t.request_id = $2`,
      [userId, body.requestId],
    );
    const previous = existing[0];
    if (previous) {
      // Списание больше баланса записывается урезанным до баланса — такой повтор тоже тот же запрос.
      const sameDebit = body.amount < 0 && previous.amount < 0 && previous.amount >= body.amount;
      if (previous.type !== 'admin_adjust' || (previous.amount !== body.amount && !sameDebit)) {
        throw new HttpError(409, 'request_id_reused', 'Этот requestId уже использован для другой операции');
      }
      return {
        transaction: toTransaction(previous),
        balance: target.balance,
        requested: body.amount,
        repeated: true,
      };
    }

    // Списать можно сколько угодно: если сумма больше баланса, списывается весь баланс (до нуля).
    const amount = body.amount < 0 ? -Math.min(-body.amount, target.balance) : body.amount;
    if (amount === 0) {
      throw new HttpError(409, 'balance_empty', 'На балансе игрока 0 монет — списывать нечего', {
        balance: target.balance,
      });
    }

    const { rows: inserted } = await db.query<{ id: number; balance_after: number }>(
      `WITH updated AS (
         UPDATE users SET balance = balance + $2::bigint WHERE id = $1 RETURNING balance
       )
       INSERT INTO transactions (user_id, type, amount, balance_after, request_id)
       SELECT $1, 'admin_adjust', $2::bigint, balance, $3 FROM updated
       RETURNING id, balance_after`,
      [userId, amount, body.requestId],
    );
    const transaction = inserted[0]!;
    await db.query(
      `INSERT INTO admin_actions (admin_id, target_user_id, action, amount, transaction_id, reason, details)
       VALUES ($1, $2, 'balance_adjust', $3, $4, $5, $6::jsonb)`,
      [
        adminId,
        userId,
        amount,
        transaction.id,
        body.reason ?? null,
        JSON.stringify({
          balanceBefore: target.balance,
          balanceAfter: transaction.balance_after,
          ...(amount !== body.amount ? { requested: body.amount } : {}),
        }),
      ],
    );
    const { rows } = await db.query<TransactionRow>(`${TRANSACTION_SELECT} WHERE t.id = $1`, [transaction.id]);
    return {
      transaction: toTransaction(rows[0]!),
      balance: transaction.balance_after,
      requested: body.amount,
      repeated: false,
    };
  });

  res.status(result.repeated ? 200 : 201).json(result);
});

const INVENTORY_LIMIT = 500;

/** Инвентарь игрока для карточки: новые сверху, не больше INVENTORY_LIMIT предметов; count и value — по всему. */
async function loadInventory(userId: number) {
  const [{ rows }, { rows: totals }] = await Promise.all([
    pool.query<InventoryRow>(
      `${INVENTORY_SELECT} WHERE ii.user_id = $1 ORDER BY ii.acquired_at DESC, ii.id DESC LIMIT $2`,
      [userId, INVENTORY_LIMIT],
    ),
    pool.query<{ count: number; value: number }>(
      `SELECT count(*)::int AS count, COALESCE(sum(COALESCE(sv.price, 5)), 0)::bigint AS value
         FROM inventory_items ii LEFT JOIN skin_variants sv ON sv.code = ii.skin_variant_code
        WHERE ii.user_id = $1`,
      [userId],
    ),
  ]);
  return { items: rows.map(toInventoryItem), count: totals[0]!.count, value: totals[0]!.value };
}

/**
 * POST /api/admin/users/:id/ban — заблокировать обычного игрока навсегда или на days дней.
 * Игрок сразу теряет все входы и не может войти, пока бан действует. Повторный бан меняет срок и причину.
 */
adminRouter.post('/users/:id/ban', async (req, res) => {
  const { userId: adminId } = auth(res);
  const userId = userIdParam(req.params.id);
  const body = parse(banSchema, req.body);
  if (userId === adminId) throw new HttpError(409, 'own_ban', 'Себя заблокировать нельзя');

  await withTransaction(async (db) => {
    const { rows } = await db.query<{ role: string }>(`SELECT role FROM users WHERE id = $1 FOR UPDATE`, [userId]);
    const target = rows[0];
    if (!target) throw new HttpError(404, 'user_not_found', 'Игрок не найден');
    if (target.role !== 'user') {
      throw new HttpError(
        403,
        'target_not_player',
        'Заблокировать можно только обычного игрока — сначала снимите права администратора',
      );
    }
    const { rows: banned } = await db.query<{ banned_until: Date | null }>(
      `UPDATE users
          SET banned_at = now(),
              banned_until = CASE WHEN $2::int IS NULL THEN NULL ELSE now() + make_interval(days => $2::int) END,
              ban_reason = $3
        WHERE id = $1
        RETURNING banned_until`,
      [userId, body.days ?? null, body.reason ?? null],
    );
    await db.query(`DELETE FROM sessions WHERE user_id = $1`, [userId]);
    await db.query(
      `INSERT INTO admin_actions (admin_id, target_user_id, action, reason, details)
       VALUES ($1, $2, 'ban', $3, $4::jsonb)`,
      [adminId, userId, body.reason ?? null, JSON.stringify({ until: iso(banned[0]!.banned_until), days: body.days ?? null })],
    );
  });

  res.json({ user: await loadUserDetail(pool, userId) });
});

/** POST /api/admin/users/:id/unban — снять бан (в том числе уже истёкший временный). */
adminRouter.post('/users/:id/unban', async (req, res) => {
  const { userId: adminId } = auth(res);
  const userId = userIdParam(req.params.id);
  const body = parse(unbanSchema, req.body);

  await withTransaction(async (db) => {
    const { rows } = await db.query<{ banned_at: Date | null; banned_until: Date | null }>(
      `SELECT banned_at, banned_until FROM users WHERE id = $1 FOR UPDATE`,
      [userId],
    );
    const target = rows[0];
    if (!target) throw new HttpError(404, 'user_not_found', 'Игрок не найден');
    if (!target.banned_at) throw new HttpError(409, 'not_banned', 'Игрок не заблокирован');
    await db.query(`UPDATE users SET banned_at = NULL, banned_until = NULL, ban_reason = NULL WHERE id = $1`, [userId]);
    await db.query(
      `INSERT INTO admin_actions (admin_id, target_user_id, action, reason, details)
       VALUES ($1, $2, 'unban', $3, $4::jsonb)`,
      [adminId, userId, body.reason ?? null, JSON.stringify({ bannedAt: iso(target.banned_at), until: iso(target.banned_until) })],
    );
  });

  res.json({ user: await loadUserDetail(pool, userId) });
});

/**
 * PATCH /api/admin/users/:id/role — выдать или снять права администратора.
 * Нельзя менять свою роль и снимать права с главного администратора (403 main_admin_protected).
 */
adminRouter.patch('/users/:id/role', async (req, res) => {
  const { userId: adminId } = auth(res);
  const userId = userIdParam(req.params.id);
  const body = parse(roleSchema, req.body);
  if (userId === adminId) {
    throw new HttpError(409, 'own_role', 'Свою роль изменить нельзя — попросите другого администратора');
  }

  const changed = await withTransaction(async (db) => {
    const { rows } = await db.query<{ role: string; is_main_admin: boolean; banned: boolean }>(
      `SELECT role, is_main_admin, ${banActive()} AS banned FROM users WHERE id = $1 FOR UPDATE`,
      [userId],
    );
    const current = rows[0];
    if (!current) throw new HttpError(404, 'user_not_found', 'Игрок не найден');
    if (current.is_main_admin && body.role !== 'admin') {
      throw new HttpError(403, 'main_admin_protected', 'Это главный администратор — снять с него права нельзя');
    }
    if (current.role === body.role) return false;
    if (body.role === 'admin' && current.banned) {
      throw new HttpError(409, 'user_banned', 'Игрок заблокирован — сначала снимите бан');
    }
    await db.query(`UPDATE users SET role = $2 WHERE id = $1`, [userId, body.role]);
    await db.query(
      `INSERT INTO admin_actions (admin_id, target_user_id, action, reason, details)
       VALUES ($1, $2, 'role_change', $3, $4::jsonb)`,
      [adminId, userId, body.reason ?? null, JSON.stringify({ from: current.role, to: body.role })],
    );
    return true;
  });

  res.json({ changed, user: await loadUserDetail(pool, userId) });
});

// ---------------------------------------------------------------------------
// Ленты: операции, ставки, действия администраторов
// ---------------------------------------------------------------------------

async function listTransactions(filter: { type?: string; userId?: number; limit: number; offset: number }) {
  const { rows } = await pool.query<TransactionRow>(
    `${TRANSACTION_SELECT}
      WHERE ($1::text IS NULL OR t.type = $1) AND ($2::bigint IS NULL OR t.user_id = $2)
      ORDER BY t.created_at DESC, t.id DESC
      LIMIT $3 OFFSET $4`,
    [filter.type ?? null, filter.userId ?? null, filter.limit + 1, filter.offset],
  );
  return pageOf(rows, filter.limit, toTransaction);
}

interface BetRow {
  id: number;
  user_id: number;
  username: string;
  game_code: string;
  game_name: string;
  amount: number;
  payout: number;
  status: string;
  created_at: Date;
  settled_at: Date | null;
}

async function listBets(filter: { game?: string; status?: string; userId?: number; limit: number; offset: number }) {
  const { rows } = await pool.query<BetRow>(
    `SELECT b.id, b.user_id, u.username, g.code AS game_code, g.name AS game_name,
            b.amount, b.payout, b.status, b.created_at, b.settled_at
       FROM bets b
       JOIN users u ON u.id = b.user_id
       JOIN games g ON g.id = b.game_id
      WHERE ($1::text IS NULL OR g.code = $1)
        AND ($2::text IS NULL OR b.status = $2)
        AND ($3::bigint IS NULL OR b.user_id = $3)
      ORDER BY b.created_at DESC, b.id DESC
      LIMIT $4 OFFSET $5`,
    [filter.game ?? null, filter.status ?? null, filter.userId ?? null, filter.limit + 1, filter.offset],
  );
  return pageOf(rows, filter.limit, (row: BetRow) => ({
    id: row.id,
    user: { id: row.user_id, username: row.username },
    game: { code: row.game_code, name: row.game_name },
    amount: row.amount,
    payout: row.payout,
    status: row.status,
    createdAt: iso(row.created_at),
    settledAt: iso(row.settled_at),
  }));
}

interface ActionRow {
  id: number;
  action: string;
  amount: number | null;
  reason: string | null;
  details: Record<string, unknown>;
  created_at: Date;
  admin_id: number | null;
  admin_username: string | null;
  target_user_id: number;
  target_username: string;
}

async function listActions(filter: { userId?: number; limit: number; offset: number }) {
  const { rows } = await pool.query<ActionRow>(
    `SELECT a.id, a.action, a.amount, a.reason, a.details, a.created_at,
            a.admin_id, au.username AS admin_username, a.target_user_id, tu.username AS target_username
       FROM admin_actions a
       LEFT JOIN users au ON au.id = a.admin_id
       JOIN users tu ON tu.id = a.target_user_id
      WHERE ($1::bigint IS NULL OR a.target_user_id = $1)
      ORDER BY a.created_at DESC, a.id DESC
      LIMIT $2 OFFSET $3`,
    [filter.userId ?? null, filter.limit + 1, filter.offset],
  );
  return pageOf(rows, filter.limit, (row: ActionRow) => ({
    id: row.id,
    action: row.action,
    amount: row.amount,
    reason: row.reason,
    details: row.details,
    createdAt: iso(row.created_at),
    // admin = null — действие из консоли (npm run admin).
    admin: row.admin_id === null ? null : { id: row.admin_id, username: row.admin_username },
    target: { id: row.target_user_id, username: row.target_username },
  }));
}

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
