import { pool, type Queryable } from '../../infrastructure/db.ts';
import { AppError } from '../../core/errors.ts';

/** SQL-условие «бан действует сейчас» для таблицы users под псевдонимом alias. */
export const banActive = (alias = 'users') =>
  `(${alias}.banned_at IS NOT NULL AND (${alias}.banned_until IS NULL OR ${alias}.banned_until > now()))`;

const banDate = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC',
});

/** Ошибка входа для заблокированного игрока: срок и причина — в тексте и в details. */
export function bannedError(until: Date | null, reason: string | null) {
  const term = until ? `до ${banDate.format(until)} (UTC)` : 'навсегда';
  return new AppError(403, 'account_banned', `Аккаунт заблокирован ${term}.${reason ? ` Причина: ${reason}` : ''}`, {
    until: until?.toISOString() ?? null,
    reason,
  });
}

interface UserRow {
  id: number;
  username: string;
  email: string;
  display_name: string;
  avatar: string;
  avatar_image: string | null;
  balance: number;
  role: string;
  is_main_admin: boolean;
  reaction_best_ms: number | null;
  created_at: Date;
  opened: number;
  unique_items: number;
}

/** Профиль игрока для интерфейса: баланс, имя, аватарка и счётчики для кабинета. */
export async function getUserProfile(userId: number, db: Queryable = pool) {
  const { rows } = await db.query<UserRow>(
    `SELECT u.id, u.username, u.email,
            COALESCE(u.display_name, u.username) AS display_name,
            u.avatar, ac.image AS avatar_image,
            u.balance, u.role, u.is_main_admin, u.reaction_best_ms, u.created_at,
            (SELECT count(*) FROM case_openings o WHERE o.user_id = u.id) AS opened,
            (SELECT count(DISTINCT (ii.item_id, ii.skin_variant_code)) FROM inventory_items ii WHERE ii.user_id = u.id) AS unique_items
       FROM users u
       LEFT JOIN cases ac ON ac.code = u.avatar
      WHERE u.id = $1`,
    [userId],
  );
  const row = rows[0];
  if (!row) throw new AppError(401, 'unauthorized', 'Аккаунт не найден. Войдите заново.');
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    displayName: row.display_name,
    avatar: row.avatar,
    avatarImage: row.avatar_image,
    balance: row.balance,
    role: row.role,
    /** Главный администратор: ему доступны резервные копии базы. */
    isMainAdmin: row.is_main_admin,
    reactionBestMs: row.reaction_best_ms,
    createdAt: row.created_at.toISOString(),
    stats: { opened: row.opened, uniqueItems: row.unique_items },
  };
}

export type UserProfile = Awaited<ReturnType<typeof getUserProfile>>;
