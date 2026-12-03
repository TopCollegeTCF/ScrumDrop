import pg from 'pg';
import type { PoolClient } from 'pg';
import { config } from '../core/config.ts';
import { AppError } from '../core/errors.ts';

// BIGINT (суммы, id, count) приходят строкой; монеты далеко от 2^53, поэтому переводим в number.
const INT8_OID = 20;
pg.types.setTypeParser(INT8_OID, (value: string) => {
  const number = Number(value);
  if (!Number.isSafeInteger(number)) throw new RangeError(`BIGINT ${value} не помещается в number`);
  return number;
});

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  max: 10,
  connectionTimeoutMillis: 5000,
});

pool.on('error', (error) => {
  console.error('PostgreSQL: ошибка простаивающего соединения', error);
});

/** То, через что можно выполнять запросы: пул или соединение внутри транзакции. */
export type Queryable = Pick<PoolClient, 'query'>;

/** Изменение баланса и запись в журнале ставки выполняются одной операцией. */
export async function moveBetCoins(db: Queryable, userId: number, betId: number, type: 'bet' | 'win', amount: number) {
  const { rows } = await db.query<{ balance_after: number }>(
    `WITH updated AS (
       UPDATE users SET balance = balance + $3::bigint
        WHERE id = $1 AND balance + $3::bigint >= 0
        RETURNING balance
     )
     INSERT INTO transactions (user_id, bet_id, type, amount, balance_after)
     SELECT $1::bigint, $2::bigint, $4::text, $3::bigint, balance FROM updated
     RETURNING balance_after`,
    [userId, betId, amount, type],
  );
  const row = rows[0];
  if (!row) throw new AppError(402, 'insufficient_funds', 'Недостаточно монет на балансе');
  return row.balance_after;
}

/** Выполняет fn в одной транзакции БД: COMMIT при успехе, ROLLBACK при любой ошибке. */
export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

interface PgError {
  code?: string;
  constraint?: string;
}

/** Нарушение уникальности (23505), при желании — конкретного индекса/ограничения. */
export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  const pgError = error as PgError | null;
  return pgError?.code === '23505' && (constraint === undefined || pgError.constraint === constraint);
}
