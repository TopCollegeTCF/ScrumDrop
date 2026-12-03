// Действия администратора над игроком: баланс, бан, роль. Каждое пишется в admin_actions
// и сообщается шине событий (core/event-bus.ts).
import { AppError } from '../../core/errors.ts';
import { events } from '../../core/event-bus.ts';
import { withTransaction } from '../../infrastructure/db.ts';
import { banActive } from '../users/profile.ts';
import { iso } from './common.ts';
import { TRANSACTION_SELECT, toTransaction, type TransactionRow } from './feeds.ts';
import { loadUserDetail } from './players.ts';

export type BalanceAdjustInput = { amount: number; reason?: string; requestId: string };
export type BanInput = { reason?: string; days?: number | null };
export type UnbanInput = { reason?: string };
export type RoleInput = { role: 'user' | 'admin'; reason?: string };

/**
 * Начислить (amount > 0) или списать (amount < 0) монеты. Только обычным игрокам.
 * Списание — любой суммы: если она больше баланса, списывается весь баланс (баланс не уходит в минус),
 * transaction.amount — сколько списано на самом деле, requested — сколько просили.
 * Причина необязательна (пустая — NULL в журнале). requestId защищает от двойной операции.
 */
export async function adjustBalance(adminId: number, userId: number, body: BalanceAdjustInput) {
  const result = await withTransaction(async (db) => {
    // Блокируем игрока: параллельные операции над его балансом выполнятся по очереди.
    const { rows: targets } = await db.query<{ role: string; balance: number }>(
      `SELECT role, balance FROM users WHERE id = $1 FOR UPDATE`,
      [userId],
    );
    const target = targets[0];
    if (!target) throw new AppError(404, 'user_not_found', 'Игрок не найден');
    if (target.role !== 'user') {
      throw new AppError(403, 'target_not_player', 'Баланс можно менять только обычным игрокам, не администраторам');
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
        throw new AppError(409, 'request_id_reused', 'Этот requestId уже использован для другой операции');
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
      throw new AppError(409, 'balance_empty', 'На балансе игрока 0 монет — списывать нечего', {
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

  if (!result.repeated) {
    await events.emit('balance:adjusted', {
      userId,
      adminId,
      amount: result.transaction.amount,
      balance: result.balance,
    });
  }
  return result;
}

/**
 * Заблокировать обычного игрока навсегда или на days дней. Игрок сразу теряет все входы
 * и не может войти, пока бан действует. Повторный бан меняет срок и причину.
 */
export async function banUser(adminId: number, userId: number, body: BanInput) {
  if (userId === adminId) throw new AppError(409, 'own_ban', 'Себя заблокировать нельзя');
  const until = await withTransaction(async (db) => {
    const { rows } = await db.query<{ role: string }>(`SELECT role FROM users WHERE id = $1 FOR UPDATE`, [userId]);
    const target = rows[0];
    if (!target) throw new AppError(404, 'user_not_found', 'Игрок не найден');
    if (target.role !== 'user') {
      throw new AppError(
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
    return iso(banned[0]!.banned_until);
  });
  await events.emit('user:banned', { userId, adminId, until });
  return loadUserDetail(userId);
}

/** Снять бан (в том числе уже истёкший временный). */
export async function unbanUser(adminId: number, userId: number, body: UnbanInput) {
  await withTransaction(async (db) => {
    const { rows } = await db.query<{ banned_at: Date | null; banned_until: Date | null }>(
      `SELECT banned_at, banned_until FROM users WHERE id = $1 FOR UPDATE`,
      [userId],
    );
    const target = rows[0];
    if (!target) throw new AppError(404, 'user_not_found', 'Игрок не найден');
    if (!target.banned_at) throw new AppError(409, 'not_banned', 'Игрок не заблокирован');
    await db.query(`UPDATE users SET banned_at = NULL, banned_until = NULL, ban_reason = NULL WHERE id = $1`, [userId]);
    await db.query(
      `INSERT INTO admin_actions (admin_id, target_user_id, action, reason, details)
       VALUES ($1, $2, 'unban', $3, $4::jsonb)`,
      [adminId, userId, body.reason ?? null, JSON.stringify({ bannedAt: iso(target.banned_at), until: iso(target.banned_until) })],
    );
  });

  await events.emit('user:unbanned', { userId, adminId });
  return loadUserDetail(userId);
}

/**
 * Выдать или снять права администратора. Нельзя менять свою роль
 * и снимать права с главного администратора (403 main_admin_protected).
 */
export async function changeRole(adminId: number, userId: number, body: RoleInput) {
  if (userId === adminId) {
    throw new AppError(409, 'own_role', 'Свою роль изменить нельзя — попросите другого администратора');
  }
  const changed = await withTransaction(async (db) => {
    const { rows } = await db.query<{ role: string; is_main_admin: boolean; banned: boolean }>(
      `SELECT role, is_main_admin, ${banActive()} AS banned FROM users WHERE id = $1 FOR UPDATE`,
      [userId],
    );
    const current = rows[0];
    if (!current) throw new AppError(404, 'user_not_found', 'Игрок не найден');
    if (current.is_main_admin && body.role !== 'admin') {
      throw new AppError(403, 'main_admin_protected', 'Это главный администратор — снять с него права нельзя');
    }
    if (current.role === body.role) return false;
    if (body.role === 'admin' && current.banned) {
      throw new AppError(409, 'user_banned', 'Игрок заблокирован — сначала снимите бан');
    }
    await db.query(`UPDATE users SET role = $2 WHERE id = $1`, [userId, body.role]);
    await db.query(
      `INSERT INTO admin_actions (admin_id, target_user_id, action, reason, details)
       VALUES ($1, $2, 'role_change', $3, $4::jsonb)`,
      [adminId, userId, body.reason ?? null, JSON.stringify({ from: current.role, to: body.role })],
    );
    return true;
  });

  return { changed, user: await loadUserDetail(userId) };
}
