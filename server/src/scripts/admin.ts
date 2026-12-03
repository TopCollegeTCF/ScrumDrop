// npm run admin -- <команда> — управление администраторами из консоли.
//
//   npm run admin -- create <логин> <почта> [--password <пароль>] [--name <имя>]
//   npm run admin -- promote <логин или почта>
//   npm run admin -- demote <логин или почта>
//   npm run admin -- main <логин или почта>
//   npm run admin -- list
//
// Первого администратора можно создать только так: в админ-панели права выдаёт
// уже существующий администратор. Действия записываются в admin_actions с admin_id = NULL.
// Первый администратор становится главным: снять с него права нельзя ни из админ-панели,
// ни командой demote — только сначала передать статус другому командой main.

import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import bcrypt from 'bcryptjs';
import type { z } from 'zod';
import { config } from '../core/config.ts';
import { isUniqueViolation, pool, withTransaction } from '../infrastructure/db.ts';
import { runMigrations } from '../infrastructure/migrate.ts';
import { closeRedis } from '../infrastructure/redis.ts';
import { emailSchema, passwordSchema, usernameSchema } from '../application/auth/credentials.ts';
import { claimMainAdmin, MAIN_ADMIN_LOCK } from '../application/admin/provisioning.ts';

const USAGE = `Управление администраторами ScrumDrop

  npm run admin -- create <логин> <почта> [--password <пароль>] [--name <имя>]
      Создать новый аккаунт администратора. Без --password пароль будет сгенерирован и показан один раз.
  npm run admin -- promote <логин или почта>
      Выдать права администратора существующему игроку.
  npm run admin -- demote <логин или почта>
      Снять права администратора (кроме главного администратора).
  npm run admin -- main <логин или почта>
      Сделать администратора главным: с него нельзя снять права. Прежний главный остаётся обычным администратором.
  npm run admin -- list
      Показать всех администраторов.`;

const CONSOLE_REASON = 'Консольная команда npm run admin';

class UsageError extends Error {}

function check<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value);
  if (!result.success) throw new UsageError(result.error.issues[0]?.message ?? 'Некорректное значение');
  return result.data;
}

async function create(username: string, email: string, password: string | undefined, name: string | undefined) {
  const login = check(usernameSchema, username);
  const mail = check(emailSchema, email);
  const generated = password === undefined;
  const secret = generated ? randomBytes(12).toString('base64url') : check(passwordSchema, password);
  const displayName = name?.trim() || null;
  if (displayName && displayName.length > 24) throw new UsageError('Имя — не длиннее 24 символов');

  const passwordHash = await bcrypt.hash(secret, config.bcryptRounds);
  let id: number;
  try {
    id = await withTransaction(async (db) => {
      const { rows } = await db.query<{ id: number }>(
        `INSERT INTO users (username, email, password_hash, display_name, role)
         VALUES ($1, $2, $3, $4, 'admin') RETURNING id`,
        [login, mail, passwordHash, displayName],
      );
      const userId = rows[0]!.id;
      await db.query(
        `INSERT INTO admin_actions (admin_id, target_user_id, action, reason, details)
         VALUES (NULL, $1, 'role_change', $2, '{"from": null, "to": "admin", "created": true}'::jsonb)`,
        [userId, CONSOLE_REASON],
      );
      return userId;
    });
  } catch (error) {
    if (isUniqueViolation(error, 'users_username_unique_ci') || isUniqueViolation(error, 'users_email_unique_ci')) {
      throw new UsageError(
        `Аккаунт с таким логином или почтой уже есть. Чтобы сделать его администратором: npm run admin -- promote ${login}`,
      );
    }
    throw error;
  }

  console.log(`Администратор создан: ${login} (id ${id}, ${mail}).`);
  if (await claimMainAdmin(id)) console.log('Это первый администратор — он назначен главным: снять с него права нельзя.');
  if (generated) {
    console.log(`Пароль: ${secret}`);
    console.log('Сохраните его сейчас — повторно он показан не будет.');
  }
}

async function setRole(loginOrEmail: string, role: 'user' | 'admin') {
  const result = await withTransaction(async (db) => {
    const { rows } = await db.query<{ id: number; username: string; role: string; is_main_admin: boolean }>(
      `SELECT id, username, role, is_main_admin FROM users
        WHERE lower(username) = lower($1) OR lower(email) = lower($1)
        LIMIT 1 FOR UPDATE`,
      [loginOrEmail.trim()],
    );
    const user = rows[0];
    if (!user) throw new UsageError(`Пользователь «${loginOrEmail}» не найден`);
    if (user.is_main_admin && role !== 'admin') {
      throw new UsageError(
        `${user.username} — главный администратор, снять с него права нельзя. ` +
          'Сначала назначьте главным другого: npm run admin -- main <логин или почта>',
      );
    }
    if (user.role === role) return { user, changed: false };
    await db.query(`UPDATE users SET role = $2 WHERE id = $1`, [user.id, role]);
    await db.query(
      `INSERT INTO admin_actions (admin_id, target_user_id, action, reason, details)
       VALUES (NULL, $1, 'role_change', $2, $3::jsonb)`,
      [user.id, CONSOLE_REASON, JSON.stringify({ from: user.role, to: role })],
    );
    return { user, changed: true };
  });

  const label = role === 'admin' ? 'администратор' : 'обычный игрок';
  console.log(
    result.changed
      ? `Готово: ${result.user.username} теперь ${label}.`
      : `Ничего не изменилось: ${result.user.username} уже ${label}.`,
  );
  if (role === 'admin' && (await claimMainAdmin(result.user.id))) {
    console.log('Это первый администратор — он назначен главным: снять с него права нельзя.');
  }
}

/** Передаёт статус главного администратора другому администратору. */
async function setMain(loginOrEmail: string) {
  const result = await withTransaction(async (db) => {
    await db.query('SELECT pg_advisory_xact_lock($1)', [MAIN_ADMIN_LOCK]);
    const { rows } = await db.query<{ id: number; username: string; role: string; is_main_admin: boolean }>(
      `SELECT id, username, role, is_main_admin FROM users
        WHERE lower(username) = lower($1) OR lower(email) = lower($1)
        LIMIT 1 FOR UPDATE`,
      [loginOrEmail.trim()],
    );
    const user = rows[0];
    if (!user) throw new UsageError(`Пользователь «${loginOrEmail}» не найден`);
    if (user.role !== 'admin') {
      throw new UsageError(`${user.username} — не администратор. Сначала: npm run admin -- promote ${user.username}`);
    }
    if (user.is_main_admin) return { user, previous: null, changed: false };
    const { rows: previous } = await db.query<{ username: string }>(
      `UPDATE users SET is_main_admin = FALSE WHERE is_main_admin RETURNING username`,
    );
    await db.query(`UPDATE users SET is_main_admin = TRUE WHERE id = $1`, [user.id]);
    await db.query(
      `INSERT INTO admin_actions (admin_id, target_user_id, action, reason, details)
       VALUES (NULL, $1, 'role_change', $2, $3::jsonb)`,
      [user.id, CONSOLE_REASON, JSON.stringify({ from: 'admin', to: 'admin', mainAdmin: true })],
    );
    return { user, previous: previous[0]?.username ?? null, changed: true };
  });

  console.log(
    result.changed
      ? `Готово: ${result.user.username} теперь главный администратор` +
          (result.previous ? ` (вместо ${result.previous}, он остаётся администратором).` : '.')
      : `Ничего не изменилось: ${result.user.username} уже главный администратор.`,
  );
}

async function list() {
  const { rows } = await pool.query<{
    id: number;
    username: string;
    email: string;
    is_main_admin: boolean;
    last_login_at: Date | null;
  }>(`SELECT id, username, email, is_main_admin, last_login_at FROM users WHERE role = 'admin' ORDER BY id`);
  if (!rows.length) {
    console.log('Администраторов пока нет. Создайте: npm run admin -- create <логин> <почта>');
    return;
  }
  console.table(
    rows.map((row) => ({
      id: row.id,
      логин: row.username,
      почта: row.email,
      главный: row.is_main_admin ? 'да' : '',
      'последний вход': row.last_login_at?.toISOString() ?? '—',
    })),
  );
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      password: { type: 'string' },
      name: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const [command, ...args] = positionals;
  if (values.help || !command) {
    console.log(USAGE);
    return;
  }

  // Таблица admin_actions появляется в миграции 005 — применяем недостающие миграции.
  await runMigrations(pool);

  if (command === 'create' && args.length === 2) await create(args[0]!, args[1]!, values.password, values.name);
  else if (command === 'promote' && args.length === 1) await setRole(args[0]!, 'admin');
  else if (command === 'demote' && args.length === 1) await setRole(args[0]!, 'user');
  else if (command === 'main' && args.length === 1) await setMain(args[0]!);
  else if (command === 'list' && args.length === 0) await list();
  else throw new UsageError(`Неизвестная команда или неверные аргументы.\n\n${USAGE}`);
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await closeRedis();
  await pool.end();
}
