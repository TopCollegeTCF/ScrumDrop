// Кошелёк игрока: баланс, журнал операций, история пополнений и демо-пополнение.
import { config } from '../../core/config.ts';
import { AppError } from '../../core/errors.ts';
import { pool, withTransaction } from '../../infrastructure/db.ts';

const TOP_UP_PRESETS = [100, 300, 500].filter((amount) => amount <= config.topUpMax);

interface TransactionRow {
  id: number;
  type: string;
  amount: number;
  balance_after: number;
  created_at: Date;
  case_name: string | null;
  game_name: string | null;
}

const toTransaction = (row: TransactionRow) => ({
  id: row.id,
  type: row.type,
  amount: row.amount,
  balanceAfter: row.balance_after,
  createdAt: row.created_at.toISOString(),
  caseName: row.case_name,
  gameName: row.game_name,
});

/** Баланс, настройки пополнения и последние 50 операций журнала. */
export async function getWallet(userId: number) {
  const [balance, journal] = await Promise.all([
    pool.query<{ balance: number }>(`SELECT balance FROM users WHERE id = $1`, [userId]),
    pool.query<TransactionRow>(
      `SELECT t.id, t.type, t.amount, t.balance_after, t.created_at,
              c.name AS case_name, g.name AS game_name
         FROM transactions t
         LEFT JOIN case_openings o ON o.id = t.opening_id
         LEFT JOIN cases c ON c.id = o.case_id
         LEFT JOIN bets b ON b.id = t.bet_id
         LEFT JOIN games g ON g.id = b.game_id
        WHERE t.user_id = $1
        ORDER BY t.created_at DESC, t.id DESC
        LIMIT 50`,
      [userId],
    ),
  ]);
  return {
    balance: balance.rows[0]?.balance ?? 0,
    topUp: { enabled: config.demoTopUp, max: config.topUpMax, presets: TOP_UP_PRESETS },
    transactions: journal.rows.map(toTransaction),
  };
}

interface TopUpRow {
  id: number;
  type: string;
  amount: number;
  balance_after: number;
  created_at: Date;
}

/**
 * История пополнений: демо-пополнения игрока и начисления администратора
 * (списания и причины корректировок сюда не попадают). Последние 100 записей, новые сверху.
 */
export async function listTopUps(userId: number) {
  const { rows } = await pool.query<TopUpRow>(
    `SELECT id, type, amount, balance_after, created_at
       FROM transactions
      WHERE user_id = $1 AND (type = 'top_up' OR (type = 'admin_adjust' AND amount > 0))
      ORDER BY created_at DESC, id DESC
      LIMIT 100`,
    [userId],
  );
  return {
    items: rows.map((row) => ({
      id: row.id,
      source: row.type === 'top_up' ? 'top_up' : 'admin',
      amount: row.amount,
      balanceAfter: row.balance_after,
      createdAt: row.created_at.toISOString(),
    })),
  };
}

/** Пополнение выключено настройкой DEMO_TOP_UP=false — 403. */
export function assertTopUpEnabled(): void {
  if (!config.demoTopUp) throw new AppError(403, 'top_up_disabled', 'Пополнение пока недоступно');
}

/**
 * Демо-пополнение виртуальных монет (без карты и реальных денег).
 * requestId защищает от двойного начисления при повторе запроса.
 */
export async function topUp(userId: number, body: { amount: number; requestId: string }) {
  assertTopUpEnabled();
  return withTransaction(async (db) => {
    // Блокируем строку игрока: параллельные пополнения с тем же requestId выполнятся по очереди.
    await db.query(`SELECT 1 FROM users WHERE id = $1 FOR UPDATE`, [userId]);

    const existing = await db.query<TransactionRow>(
      `SELECT id, type, amount, balance_after, created_at, NULL AS case_name, NULL AS game_name
         FROM transactions WHERE user_id = $1 AND request_id = $2`,
      [userId, body.requestId],
    );
    const previous = existing.rows[0];
    if (previous) {
      if (previous.type !== 'top_up' || previous.amount !== body.amount) {
        throw new AppError(409, 'request_id_reused', 'Этот requestId уже использован для другой операции');
      }
      const { rows } = await db.query<{ balance: number }>(`SELECT balance FROM users WHERE id = $1`, [userId]);
      return { transaction: toTransaction(previous), balance: rows[0]!.balance, repeated: true };
    }

    const { rows } = await db.query<TransactionRow>(
      `WITH updated AS (
         UPDATE users SET balance = balance + $2::bigint WHERE id = $1 RETURNING balance
       )
       INSERT INTO transactions (user_id, type, amount, balance_after, request_id)
       SELECT $1, 'top_up', $2::bigint, balance, $3 FROM updated
       RETURNING id, type, amount, balance_after, created_at, NULL AS case_name, NULL AS game_name`,
      [userId, body.amount, body.requestId],
    );
    const row = rows[0]!;
    return { transaction: toTransaction(row), balance: row.balance_after, repeated: false };
  });
}
