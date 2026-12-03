// Профиль игрока: имя, аватарка, история игр, рекорд «Теста реакции».
import { AppError } from '../../core/errors.ts';
import { pool } from '../../infrastructure/db.ts';

/** История ставок и покерных раздач: последние 50 записей, новые сверху. */
export async function getGameHistory(userId: number) {
  const { rows } = await pool.query<{
    code: string;
    name: string;
    amount: number;
    payout: number;
    status: 'pending' | 'won' | 'lost' | 'void';
    created_at: Date;
  }>(
    `WITH recent_bets AS (
       SELECT b.id, g.code, g.name, b.amount, b.payout, b.status, b.created_at
         FROM bets b JOIN games g ON g.id = b.game_id
        WHERE b.user_id = $1 AND g.code <> 'poker'
        ORDER BY b.created_at DESC, b.id DESC LIMIT 50
     ), recent_hands AS (
       SELECT h.id, 'poker' AS code, 'Покер' AS name, h.invested AS amount, h.won AS payout,
              CASE WHEN h.won > 0 THEN 'won' ELSE 'lost' END AS status, h.created_at
         FROM poker_hands h WHERE h.user_id = $1
        ORDER BY h.created_at DESC, h.id DESC LIMIT 50
     )
     SELECT * FROM (SELECT * FROM recent_bets UNION ALL SELECT * FROM recent_hands) AS history
     ORDER BY created_at DESC, code, id DESC LIMIT 50`,
    [userId],
  );
  return {
    games: rows.map(({ code, name, amount, payout, status, created_at }) => ({
      code, name, amount, payout, status, createdAt: created_at.toISOString(),
    })),
  };
}

/** Новое имя и/или аватарка (код активного кейса из каталога). */
export async function updateProfile(userId: number, patch: { displayName?: string; avatar?: string }): Promise<void> {
  if (patch.avatar !== undefined) {
    const { rowCount } = await pool.query(`SELECT 1 FROM cases WHERE code = $1 AND is_active`, [patch.avatar]);
    if (!rowCount) throw new AppError(400, 'validation_error', 'Такой аватарки нет', { field: 'avatar' });
  }
  await pool.query(
    `UPDATE users
        SET display_name = COALESCE($2, display_name),
            avatar = COALESCE($3, avatar)
      WHERE id = $1`,
    [userId, patch.displayName ?? null, patch.avatar ?? null],
  );
}

/** Результат «Теста реакции»: сохраняется, если это рекорд. */
export async function recordReaction(userId: number, timeMs: number) {
  const updated = await pool.query<{ reaction_best_ms: number }>(
    `UPDATE users SET reaction_best_ms = $2
      WHERE id = $1 AND (reaction_best_ms IS NULL OR reaction_best_ms > $2)
      RETURNING reaction_best_ms`,
    [userId, timeMs],
  );
  if (updated.rows[0]) return { timeMs, bestMs: updated.rows[0].reaction_best_ms, isRecord: true };
  const { rows } = await pool.query<{ reaction_best_ms: number }>(`SELECT reaction_best_ms FROM users WHERE id = $1`, [
    userId,
  ]);
  return { timeMs, bestMs: rows[0]?.reaction_best_ms ?? timeMs, isRecord: false };
}
