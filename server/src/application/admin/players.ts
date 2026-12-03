// Игроки в админ-панели: поиск, карточка, инвентарь.
import { AppError } from '../../core/errors.ts';
import type { Queryable } from '../../infrastructure/db.ts';
import { pool } from '../../infrastructure/db.ts';
import { INVENTORY_SELECT, toInventoryItem, type InventoryRow } from '../inventory/inventory-service.ts';
import { banActive } from '../users/profile.ts';
import { iso, type Page } from './common.ts';
import { listActions, listBets, listTransactions } from './feeds.ts';

export const USER_SORT_KEYS = ['created', 'balance', 'last_login', 'top_ups'] as const;
const USER_SORTS: Record<(typeof USER_SORT_KEYS)[number], string> = {
  created: 'u.created_at DESC, u.id DESC',
  balance: 'u.balance DESC, u.id DESC',
  last_login: 'u.last_login_at DESC NULLS LAST, u.id DESC',
  top_ups: 'top_up_sum DESC, u.id DESC',
};

export type UserSort = (typeof USER_SORT_KEYS)[number];
export type UsersQuery = { q?: string; role?: 'user' | 'admin'; status?: 'banned' | 'active'; sort?: UserSort } & Page;

/** Строка для ILIKE: % и _ из запроса ищутся буквально. */
const likePattern = (text: string) => `%${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;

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

/** Список игроков с поиском по логину, почте, имени и id. */
export async function listUsers(query: UsersQuery) {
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
  return {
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
  };
}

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

export async function loadUserDetail(userId: number, db: Queryable = pool) {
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
  if (!row) throw new AppError(404, 'user_not_found', 'Игрок не найден');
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

/** Карточка игрока с последними операциями, ставками, действиями админов и инвентарём. */
export async function getUserCard(userId: number) {
  const user = await loadUserDetail(userId);
  const [transactions, bets, actions, inventory] = await Promise.all([
    listTransactions({ userId, limit: 30, offset: 0 }),
    listBets({ userId, limit: 30, offset: 0 }),
    listActions({ userId, limit: 20, offset: 0 }),
    loadInventory(userId),
  ]);
  return { user, transactions, bets, actions, inventory };
}

const INVENTORY_LIMIT = 500;

/** Инвентарь игрока для карточки: новые сверху, не больше INVENTORY_LIMIT предметов; count и value — по всему. */
export async function loadInventory(userId: number) {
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

