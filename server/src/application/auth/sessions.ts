// Сессии входа: в БД хранится только SHA-256 токена, сам токен уходит в cookie (api/middleware/session.ts).
import { createHash, randomBytes } from 'node:crypto';
import { config } from '../../core/config.ts';
import { pool, type Queryable } from '../../infrastructure/db.ts';
import { banActive } from '../users/profile.ts';

export interface NewSession {
  token: string;
  expiresAt: Date;
}

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** Создаёт сессию и возвращает токен для cookie. */
export async function createSession(db: Queryable, userId: number, userAgent: string | undefined): Promise<NewSession> {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + config.sessionTtlDays * 24 * 60 * 60 * 1000);
  await db.query(
    `INSERT INTO sessions (user_id, token_hash, user_agent, expires_at) VALUES ($1, $2, $3, $4)`,
    [userId, hashToken(token), userAgent?.slice(0, 300) ?? null, expiresAt],
  );
  return { token, expiresAt };
}

/** Действующая сессия по токену из cookie. Сессии заблокированного игрока не действуют (при бане они ещё и удаляются). */
export async function findSession(token: string): Promise<{ userId: number; sessionId: number } | null> {
  const { rows } = await pool.query<{ id: number; user_id: number }>(
    `SELECT s.id, s.user_id FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now() AND NOT ${banActive('u')}`,
    [hashToken(token)],
  );
  const row = rows[0];
  return row ? { userId: row.user_id, sessionId: row.id } : null;
}

export async function deleteSession(sessionId: number): Promise<void> {
  await pool.query(`DELETE FROM sessions WHERE id = $1`, [sessionId]);
}
