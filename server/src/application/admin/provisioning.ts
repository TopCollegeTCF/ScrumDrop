// Администраторы без консоли — для хостинга, где нельзя запустить npm run admin.
//
// Три способа, можно все сразу:
//   • секреты ADMIN_USERNAME, ADMIN_EMAIL и ADMIN_PASSWORD — при старте сервера (после миграций)
//     создаётся аккаунт администратора с этим паролем. Регистрироваться заранее не нужно.
//     Если аккаунт уже есть, сервер только сверяет пароль с секретом: новый пароль в секрете
//     заменяет старый и закрывает все входы этого аккаунта;
//   • секрет ADMIN_USERS — логины или почты через запятую, применяется при старте сервера;
//   • файл ADMINS_FILE (в Docker — /data/admins.txt): по логину или почте на строку. Сервер
//     проверяет файл каждые 15 секунд и применяет его без перезапуска; итог пишет рядом
//     в admins-status.txt, чтобы его можно было скачать и проверить.
//
// ADMIN_USERS и admins.txt выдают права только аккаунтам, которые уже существовали в момент
// применения списка, — не тем, что зарегистрируются позже: иначе незанятый логин из списка мог бы
// занять кто угодно. Порядок для них: зарегистрироваться на сайте → задать ADMIN_USERS или загрузить admins.txt.
// По той же причине ADMIN_USERNAME не делает администратором обычного игрока, который уже занял
// этот логин или почту, — сервер только пишет об этом в лог.
//
// Главный администратор — самый первый администратор проекта: на хостинге это аккаунт из секретов
// ADMIN_USERNAME/ADMIN_PASSWORD, созданный при первом запуске (если секретов нет — первый, кто
// получил права через ADMIN_USERS, admins.txt или консоль). Другие администраторы не могут снять
// с него права (users.is_main_admin, миграция 015). Передать статус можно только из консоли:
// npm run admin -- main <логин или почта>.

import { readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import { config } from '../../core/config.ts';
import { pool, withTransaction } from '../../infrastructure/db.ts';
import type { Queryable } from '../../infrastructure/db.ts';
import { emailSchema, passwordSchema, usernameSchema } from '../auth/credentials.ts';

export interface ConfiguredAdmins {
  /** Получили права сейчас. */
  granted: string[];
  /** Уже были администраторами. */
  already: string[];
  /** Аккаунт зарегистрирован позже, чем применён список, — прав не получил. */
  tooNew: string[];
  /** В списке, но такого аккаунта нет. */
  missing: string[];
}

/** Логины и почты из текста: через запятую или по одному на строке; # — комментарий. */
export function parseAdminList(text: string): string[] {
  const items = text
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*/, ''))
    .flatMap((line) => line.split(','))
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
  return [...new Set(items)];
}

// pg_advisory_xact_lock: назначение и передача главного администратора не идут одновременно.
export const MAIN_ADMIN_LOCK = 7_240_010;

/**
 * Делает администратора userId главным, если главного ещё нет. Отдельная транзакция —
 * вызывать после того, как выдача прав сохранена. Возвращает true, если назначен сейчас.
 */
export async function claimMainAdmin(userId: number): Promise<boolean> {
  return withTransaction(async (db) => {
    await db.query('SELECT pg_advisory_xact_lock($1)', [MAIN_ADMIN_LOCK]);
    const { rowCount } = await db.query(
      `UPDATE users SET is_main_admin = TRUE
        WHERE id = $1 AND role = 'admin' AND NOT EXISTS (SELECT 1 FROM users WHERE is_main_admin)`,
      [userId],
    );
    return (rowCount ?? 0) > 0;
  });
}

/**
 * Выдаёт роль admin аккаунтам из списка, зарегистрированным не позже existedAt,
 * и записывает это в журнал администраторов (admin_actions, admin_id = NULL).
 */
export async function grantConfiguredAdmins(
  db: Queryable,
  list: string[],
  existedAt: Date,
  reason: string,
): Promise<ConfiguredAdmins> {
  const wanted = parseAdminList(list.join(','));
  if (!wanted.length) return { granted: [], already: [], tooNew: [], missing: [] };

  const { rows: found } = await db.query<{ username: string; email: string; role: string; is_new: boolean }>(
    `SELECT username, email, role, created_at > $2 AS is_new FROM users
      WHERE lower(username) = ANY($1::text[]) OR lower(email) = ANY($1::text[])`,
    [wanted, existedAt],
  );
  const { rows: granted } = await db.query<{ id: number; username: string }>(
    `UPDATE users SET role = 'admin'
      WHERE role <> 'admin' AND created_at <= $2
        AND (lower(username) = ANY($1::text[]) OR lower(email) = ANY($1::text[]))
      RETURNING id, username`,
    [wanted, existedAt],
  );
  for (const user of granted) {
    await db.query(
      `INSERT INTO admin_actions (admin_id, target_user_id, action, reason, details)
       VALUES (NULL, $1, 'role_change', $2, '{"from": "user", "to": "admin"}'::jsonb)`,
      [user.id, reason],
    );
  }

  // Первый в истории администратор становится главным (если главного ещё нет).
  const [first] = [...granted].sort((a, b) => a.id - b.id);
  if (first) await claimMainAdmin(first.id);

  const grantedNames = new Set(granted.map((u) => u.username));
  const matched = new Set(found.flatMap((u) => [u.username.toLowerCase(), u.email.toLowerCase()]));
  return {
    granted: [...grantedNames],
    already: found.filter((u) => u.role === 'admin').map((u) => u.username),
    tooNew: found.filter((u) => u.role !== 'admin' && u.is_new && !grantedNames.has(u.username)).map((u) => u.username),
    missing: wanted.filter((item) => !matched.has(item)),
  };
}

/** Итог — строками для лога и файла статуса. */
export function describeAdmins(source: string, result: ConfiguredAdmins): string[] {
  const lines: string[] = [];
  if (result.granted.length) lines.push(`${source}: права администратора выданы — ${result.granted.join(', ')}.`);
  if (result.already.length) lines.push(`${source}: уже администраторы — ${result.already.join(', ')}.`);
  if (result.tooNew.length) {
    lines.push(
      `${source}: зарегистрированы позже, чем применён список, — ${result.tooNew.join(', ')}. ` +
        'Примените список ещё раз (перезапуск или повторная загрузка файла).',
    );
  }
  if (result.missing.length) {
    lines.push(`${source}: аккаунты не найдены — ${result.missing.join(', ')}. Сначала зарегистрируйтесь на сайте.`);
  }
  if (!lines.length) lines.push(`${source}: список пуст.`);
  return lines;
}

/** Секрет ADMIN_USERS — при старте сервера. */
export async function applyAdminUsersSetting(log: (line: string) => void = console.log) {
  if (!config.adminUsers.length) return;
  const result = await grantConfiguredAdmins(pool, config.adminUsers, new Date(), 'Настройка ADMIN_USERS');
  for (const line of describeAdmins('ADMIN_USERS', result)) log(line);
}

/**
 * Применяет файл со списком администраторов и пишет итог в admins-status.txt рядом с ним.
 * Возвращает итог или null, если файла нет.
 */
export async function applyAdminsFile(file: string, now = new Date()): Promise<ConfiguredAdmins | null> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    return null;
  }
  const result = await grantConfiguredAdmins(pool, parseAdminList(text), now, `Файл ${path.basename(file)}`);
  const lines = describeAdmins(path.basename(file), result);
  const status = [`Проверено: ${now.toISOString()}`, ...lines, ''].join('\n');
  // Папка может быть только для чтения — тогда итог останется лишь в логе.
  await writeFile(path.join(path.dirname(file), 'admins-status.txt'), status).catch(() => {});
  return result;
}

/** Следит за ADMINS_FILE: новый или изменённый файл применяется без перезапуска. */
export function watchAdminsFile(file = config.adminsFile, intervalMs = 15_000, log: (line: string) => void = console.log) {
  if (!file) return () => {};
  let seen = '';
  let busy = false;
  const check = async () => {
    if (busy) return;
    busy = true;
    try {
      const info = await stat(file).catch(() => null);
      const key = info ? `${info.mtimeMs}:${info.size}` : '';
      if (!info || key === seen) return;
      seen = key;
      const result = await applyAdminsFile(file);
      if (result) for (const line of describeAdmins(path.basename(file), result)) log(line);
    } catch (error) {
      log(`Не удалось применить ${file}: ${error instanceof Error ? error.message : error}`);
    } finally {
      busy = false;
    }
  };
  void check();
  const timer = setInterval(check, intervalMs).unref();
  return () => clearInterval(timer);
}


// ---------------------------------------------------------------------------
// Администратор из секретов ADMIN_USERNAME, ADMIN_EMAIL, ADMIN_PASSWORD
// ---------------------------------------------------------------------------

export interface SecretAdmin {
  username: string;
  email: string;
  password: string;
}

export type SecretAdminResult =
  /** Аккаунта не было — создан администратором с паролем из секрета. */
  | { status: 'created'; username: string }
  /** Администратор уже есть; passwordUpdated — пароль заменён на значение из секрета. */
  | { status: 'exists'; username: string; passwordUpdated: boolean }
  /** Логин или почта заняты обычным игроком — права не выданы. */
  | { status: 'taken'; username: string }
  /** Логин принадлежит одному аккаунту, почта — другому. */
  | { status: 'conflict'; usernames: string[] };

const SECRET_REASON = 'Секреты ADMIN_USERNAME и ADMIN_PASSWORD';

/** Проверяет значения секретов теми же правилами, что и регистрация. */
export function parseSecretAdmin(values: { username: string; email: string; password: string }): SecretAdmin {
  const missing = (
    [
      ['ADMIN_USERNAME', values.username],
      ['ADMIN_EMAIL', values.email],
      ['ADMIN_PASSWORD', values.password],
    ] as const
  )
    .filter(([, value]) => !value)
    .map(([name]) => name);
  if (missing.length) throw new Error(`не задано: ${missing.join(', ')}`);

  const checks = [
    ['ADMIN_USERNAME', usernameSchema.safeParse(values.username)],
    ['ADMIN_EMAIL', emailSchema.safeParse(values.email)],
    ['ADMIN_PASSWORD', passwordSchema.safeParse(values.password)],
  ] as const;
  for (const [name, result] of checks) {
    if (!result.success) throw new Error(`${name}: ${result.error.issues[0]?.message ?? 'некорректное значение'}`);
  }
  return { username: checks[0][1].data!, email: checks[1][1].data!, password: checks[2][1].data! };
}

/**
 * Создаёт администратора из секретов, если такого аккаунта ещё нет.
 * Уже существующему администратору приводит пароль к значению секрета.
 * Обычного игрока с тем же логином или почтой не трогает.
 */
export async function ensureSecretAdmin(secret: SecretAdmin): Promise<SecretAdminResult> {
  for (let attempt = 0; ; attempt++) {
    let adminId = null as number | null; // присваивается внутри транзакции
    const result = await withTransaction(async (db) => {
      const { rows } = await db.query<{ id: number; username: string; role: string; password_hash: string }>(
        `SELECT id, username, role, password_hash FROM users
          WHERE lower(username) = lower($1) OR lower(email) = lower($2)
          ORDER BY id FOR UPDATE`,
        [secret.username, secret.email],
      );

      if (rows.length > 1) return { status: 'conflict', usernames: rows.map((u) => u.username) } as const;

      const existing = rows[0];
      if (existing) {
        if (existing.role !== 'admin') return { status: 'taken', username: existing.username } as const;
        adminId = existing.id;
        if (await bcrypt.compare(secret.password, existing.password_hash)) {
          return { status: 'exists', username: existing.username, passwordUpdated: false } as const;
        }
        // Пароль в секрете сменили — значит, старый больше не должен открывать аккаунт.
        const hash = await bcrypt.hash(secret.password, config.bcryptRounds);
        await db.query(`UPDATE users SET password_hash = $2 WHERE id = $1`, [existing.id, hash]);
        await db.query(`DELETE FROM sessions WHERE user_id = $1`, [existing.id]);
        return { status: 'exists', username: existing.username, passwordUpdated: true } as const;
      }

      const hash = await bcrypt.hash(secret.password, config.bcryptRounds);
      // ON CONFLICT: другой экземпляр сервера мог создать аккаунт одновременно с нами.
      const { rows: created } = await db.query<{ id: number; username: string }>(
        `INSERT INTO users (username, email, password_hash, role)
         VALUES ($1, $2, $3, 'admin')
         ON CONFLICT DO NOTHING
         RETURNING id, username`,
        [secret.username, secret.email, hash],
      );
      const user = created[0];
      if (!user) return null;
      adminId = user.id;
      await db.query(
        `INSERT INTO admin_actions (admin_id, target_user_id, action, reason, details)
         VALUES (NULL, $1, 'role_change', $2, '{"from": null, "to": "admin", "created": true}'::jsonb)`,
        [user.id, SECRET_REASON],
      );
      return { status: 'created', username: user.username } as const;
    });
    // Администратор из секретов, созданный при первом запуске, — главный: снять его права нельзя.
    if (result && adminId !== null) await claimMainAdmin(adminId);
    if (result) return result;
    if (attempt >= 2) throw new Error('аккаунт одновременно создаётся в другом месте, попробуйте перезапустить сервер');
  }
}

/** Итог — строкой для лога. Пароль в лог не попадает. */
export function describeSecretAdmin(result: SecretAdminResult): string {
  switch (result.status) {
    case 'created':
      return `ADMIN_USERNAME: создан администратор ${result.username}. Войдите на сайте с паролем из ADMIN_PASSWORD.`;
    case 'exists':
      return result.passwordUpdated
        ? `ADMIN_USERNAME: пароль администратора ${result.username} заменён на значение ADMIN_PASSWORD, прежние входы закрыты.`
        : `ADMIN_USERNAME: администратор ${result.username} уже есть.`;
    case 'taken':
      return (
        `ADMIN_USERNAME: логин или почта уже заняты обычным игроком ${result.username} — права не выданы. ` +
        'Если это ваш аккаунт, добавьте его в ADMIN_USERS; иначе выберите другие ADMIN_USERNAME и ADMIN_EMAIL.'
      );
    case 'conflict':
      return (
        `ADMIN_USERNAME: логин и почта принадлежат разным аккаунтам (${result.usernames.join(', ')}) — ничего не изменено. ` +
        'Укажите логин и почту одного аккаунта или новые, ещё не занятые.'
      );
  }
}

/** Секреты ADMIN_USERNAME, ADMIN_EMAIL, ADMIN_PASSWORD — при старте сервера. Ошибка настройки не роняет сайт. */
export async function applySecretAdminSetting(log: (line: string) => void = console.log) {
  const { adminUsername: username, adminEmail: email, adminPassword: password } = config;
  if (!username && !email && !password) return;
  let secret: SecretAdmin;
  try {
    secret = parseSecretAdmin({ username, email, password });
  } catch (error) {
    log(`ADMIN_USERNAME: администратор не создан — ${error instanceof Error ? error.message : error}.`);
    return;
  }
  log(describeSecretAdmin(await ensureSecretAdmin(secret)));
  const { rows } = await pool.query<{ username: string }>(`SELECT username FROM users WHERE is_main_admin`);
  if (rows[0]) log(`Главный администратор: ${rows[0].username} — другие администраторы не могут снять с него права.`);
}
