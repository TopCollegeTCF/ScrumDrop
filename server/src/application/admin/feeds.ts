// Ленты админ-панели: операции, ставки, действия администраторов.
import { pool } from '../../infrastructure/db.ts';
import { iso, pageOf, type Page } from './common.ts';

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
export const BET_STATUSES = ['pending', 'won', 'lost', 'void'] as const;

export interface TransactionRow {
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

export const TRANSACTION_SELECT = `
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

export const toTransaction = (row: TransactionRow) => ({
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

export async function listTransactions(filter: { type?: string; userId?: number } & Page) {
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

export async function listBets(filter: { game?: string; status?: string; userId?: number } & Page) {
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

export async function listActions(filter: { userId?: number } & Page) {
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


