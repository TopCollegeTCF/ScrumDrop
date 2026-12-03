// Регистрация и вход: аккаунт со стартовым бонусом, проверка пароля и бана, новая сессия.
import bcrypt from 'bcryptjs';
import { config } from '../../core/config.ts';
import { AppError } from '../../core/errors.ts';
import { isUniqueViolation, pool, withTransaction } from '../../infrastructure/db.ts';
import { banActive, bannedError } from '../users/profile.ts';
import type { LoginInput, RegisterInput } from './credentials.ts';
import { createSession, deleteSession, type NewSession } from './sessions.ts';

// Хеш для сравнения, когда пользователя нет: время ответа не выдаёт, существует ли логин.
let dummyHash: string | undefined;
const getDummyHash = async () => (dummyHash ??= await bcrypt.hash('scrumdrop-dummy-password', config.bcryptRounds));

/** Новый аккаунт со стартовым бонусом и сразу вход. */
export async function register(input: RegisterInput, userAgent: string | undefined) {
  const passwordHash = await bcrypt.hash(input.password, config.bcryptRounds);
  try {
    return await withTransaction(async (db) => {
      const { rows } = await db.query<{ id: number }>(
        `INSERT INTO users (username, email, password_hash, display_name, last_login_at)
         VALUES ($1, $2, $3, $4, now())
         RETURNING id`,
        [input.username, input.email, passwordHash, input.displayName ?? null],
      );
      const userId = rows[0]!.id;

      // Стартовый бонус: баланс меняется только вместе с записью в журнал (см. db/README.md).
      if (config.signupBonus > 0) {
        await db.query(
          `WITH updated AS (
             UPDATE users SET balance = balance + $2::bigint WHERE id = $1 RETURNING balance
           )
           INSERT INTO transactions (user_id, type, amount, balance_after)
           SELECT $1, 'signup_bonus', $2::bigint, balance FROM updated`,
          [userId, config.signupBonus],
        );
        await db.query(`INSERT INTO bonuses (user_id, bonus_type, amount) VALUES ($1, 'signup_bonus', $2)`, [
          userId,
          config.signupBonus,
        ]);
      }

      const session = await createSession(db, userId, userAgent);
      return { userId, session };
    });
  } catch (error) {
    if (isUniqueViolation(error, 'users_username_unique_ci')) {
      throw new AppError(409, 'username_taken', 'Этот логин уже занят', { field: 'username' });
    }
    if (isUniqueViolation(error, 'users_email_unique_ci')) {
      throw new AppError(409, 'email_taken', 'Эта почта уже зарегистрирована', { field: 'email' });
    }
    throw error;
  }
}

/** Вход по логину или почте. */
export async function login(input: LoginInput, userAgent: string | undefined): Promise<{ userId: number; session: NewSession }> {
  const { rows } = await pool.query<{
    id: number;
    password_hash: string;
    banned: boolean;
    banned_until: Date | null;
    ban_reason: string | null;
  }>(
    `SELECT id, password_hash, ${banActive()} AS banned, banned_until, ban_reason FROM users
      WHERE lower(username) = lower($1) OR lower(email) = lower($1)
      LIMIT 1`,
    [input.login],
  );
  const user = rows[0];
  const passwordOk = await bcrypt.compare(input.password, user?.password_hash ?? (await getDummyHash()));
  if (!user || !passwordOk) {
    throw new AppError(401, 'invalid_credentials', 'Неверный логин или пароль');
  }
  // О бане сообщаем только после верного пароля: по одному логину нельзя узнать, заблокирован ли игрок.
  if (user.banned) throw bannedError(user.banned_until, user.ban_reason);

  const session = await withTransaction(async (db) => {
    await db.query(`UPDATE users SET last_login_at = now() WHERE id = $1`, [user.id]);
    await db.query(`DELETE FROM sessions WHERE user_id = $1 AND expires_at <= now()`, [user.id]);
    return createSession(db, user.id, userAgent);
  });
  return { userId: user.id, session };
}

/** Выход: завершает текущую сессию. */
export async function logout(sessionId: number): Promise<void> {
  await deleteSession(sessionId);
}
