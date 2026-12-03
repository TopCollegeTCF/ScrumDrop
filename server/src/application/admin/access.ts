// Проверки прав администратора, которым нужна база.
import { AppError } from '../../core/errors.ts';
import { pool } from '../../infrastructure/db.ts';

/** Роль проверяется по базе на каждый запрос, поэтому снятие прав действует сразу. */
export async function assertAdmin(userId: number): Promise<void> {
  const { rows } = await pool.query<{ role: string }>(`SELECT role FROM users WHERE id = $1`, [userId]);
  if (rows[0]?.role !== 'admin') {
    throw new AppError(403, 'admin_only', 'Раздел доступен только администраторам');
  }
}

/** Главный администратор (users.is_main_admin) — только он работает с резервными копиями. */
export async function assertMainAdmin(userId: number): Promise<void> {
  const { rows } = await pool.query<{ is_main_admin: boolean }>(`SELECT is_main_admin FROM users WHERE id = $1`, [userId]);
  if (!rows[0]?.is_main_admin) {
    throw new AppError(403, 'main_admin_only', 'Резервные копии доступны только главному администратору');
  }
}

export async function usernameOf(userId: number): Promise<string | null> {
  const { rows } = await pool.query<{ username: string }>(`SELECT username FROM users WHERE id = $1`, [userId]);
  return rows[0]?.username ?? null;
}
