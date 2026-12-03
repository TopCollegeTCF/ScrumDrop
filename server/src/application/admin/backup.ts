// Резервная копия базы данных: выгрузка и восстановление без pg_dump — средствами самого сервера.
// Нужна, чтобы перенести сайт на другой сервер или откатиться к сохранённому состоянию.
// Доступна только главному администратору (api/routes/backup.ts).
//
// Формат файла — текст в gzip, по строке на запись:
//
//   SCRUMDROP-BACKUP 1
//   {"createdAt": …, "migrations": [...], "tables": [{"name", "columns", "rows"}, …]}
//   #users
//   {"id": 1, "username": "…", …}        ← строка таблицы, как её отдал row_to_json
//   #transactions
//   …
//   #end
//
// Строки таблиц собирает и разбирает сам PostgreSQL (row_to_json и jsonb_populate_recordset),
// поэтому типы сохраняются точно: bigint, jsonb, даты, uuid. Таблицы идут в порядке внешних ключей.
// Таблица sessions не выгружается: после восстановления все входят заново.

import { createGunzip } from 'node:zlib';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import type { PoolClient } from 'pg';
import { pool } from '../../infrastructure/db.ts';
import { AppError } from '../../core/errors.ts';
import { events } from '../../core/event-bus.ts';

export const BACKUP_MAGIC = 'SCRUMDROP-BACKUP 1';
/** Не выгружаются: журнал миграций сверяется отдельно, сессии — входы с конкретного сервера. */
const SKIPPED_TABLES = new Set(['schema_migrations', 'sessions']);
// pg_advisory_xact_lock: два восстановления не идут одновременно.
const BACKUP_LOCK = 7_240_011;
const FETCH_ROWS = 2000;
const INSERT_ROWS = 1000;
const INSERT_CHARS = 4 * 1024 * 1024;

export interface BackupTable {
  name: string;
  columns: string[];
  rows: number;
}

export interface BackupHeader {
  app: 'ScrumDrop';
  createdAt: string;
  createdBy: string | null;
  migrations: string[];
  tables: BackupTable[];
}

interface TableInfo {
  name: string;
  columns: string[];
  /** Столбцы GENERATED … AS IDENTITY — после восстановления сдвигаем их счётчики. */
  identity: string[];
  primaryKey: string[];
}

const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"';

/** Таблицы схемы public в порядке внешних ключей: сначала те, на которые ссылаются. */
export async function describeTables(db: Pick<PoolClient, 'query'>): Promise<TableInfo[]> {
  const { rows: tables } = await db.query<{ name: string }>(
    `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') ORDER BY c.relname`,
  );
  const { rows: columns } = await db.query<{ table: string; column: string; identity: boolean }>(
    `SELECT table_name AS table, column_name AS column, is_identity = 'YES' AS identity
       FROM information_schema.columns
      WHERE table_schema = 'public' AND is_generated = 'NEVER'
      ORDER BY table_name, ordinal_position`,
  );
  const { rows: keys } = await db.query<{ table: string; column: string }>(
    `SELECT c.relname AS table, a.attname AS column
       FROM pg_index i
       JOIN pg_class c ON c.oid = i.indrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, pos) ON TRUE
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
      WHERE n.nspname = 'public' AND i.indisprimary
      ORDER BY c.relname, k.pos`,
  );
  const { rows: links } = await db.query<{ child: string; parent: string }>(
    `SELECT DISTINCT ch.relname AS child, pa.relname AS parent
       FROM pg_constraint f
       JOIN pg_class ch ON ch.oid = f.conrelid
       JOIN pg_class pa ON pa.oid = f.confrelid
       JOIN pg_namespace n ON n.oid = ch.relnamespace
      WHERE f.contype = 'f' AND n.nspname = 'public' AND ch.oid <> pa.oid`,
  );

  const info = new Map<string, TableInfo>();
  for (const { name } of tables) {
    if (!SKIPPED_TABLES.has(name)) info.set(name, { name, columns: [], identity: [], primaryKey: [] });
  }
  for (const c of columns) {
    const table = info.get(c.table);
    if (!table) continue;
    table.columns.push(c.column);
    if (c.identity) table.identity.push(c.column);
  }
  for (const k of keys) info.get(k.table)?.primaryKey.push(k.column);

  // Топологическая сортировка (Кан): таблица идёт после всех, на которые ссылается.
  const parents = new Map<string, Set<string>>([...info.keys()].map((name) => [name, new Set<string>()]));
  for (const { child, parent } of links) {
    if (info.has(child) && info.has(parent)) parents.get(child)!.add(parent);
  }
  const ordered: TableInfo[] = [];
  const done = new Set<string>();
  while (ordered.length < info.size) {
    const ready = [...info.keys()].filter((name) => !done.has(name) && [...parents.get(name)!].every((p) => done.has(p)));
    if (!ready.length) throw new Error('Таблицы ссылаются друг на друга по кругу — порядок выгрузки не определить');
    for (const name of ready) {
      done.add(name);
      ordered.push(info.get(name)!);
    }
  }
  return ordered;
}

async function appliedMigrations(db: Pick<PoolClient, 'query'>): Promise<string[]> {
  const { rows } = await db.query<{ name: string }>(`SELECT name FROM schema_migrations ORDER BY name`);
  return rows.map((row) => row.name);
}

/** Сводка для страницы: таблицы, строки, размер базы, применённые миграции. */
export async function backupInfo() {
  const client = await pool.connect();
  try {
    const tables = await describeTables(client);
    const counted: { name: string; rows: number }[] = [];
    for (const table of tables) {
      const { rows } = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${quote(table.name)}`);
      counted.push({ name: table.name, rows: rows[0]!.n });
    }
    const { rows: size } = await client.query<{ bytes: string }>(`SELECT pg_database_size(current_database())::text AS bytes`);
    return { tables: counted, databaseBytes: Number(size[0]!.bytes), migrations: await appliedMigrations(client) };
  } finally {
    client.release();
  }
}

/**
 * Выгрузка: строки файла по порядку. Всё читается в одной транзакции REPEATABLE READ —
 * копия согласована, даже если игроки в это время делают ставки.
 */
export async function* exportBackup(createdBy: string | null): AsyncGenerator<string> {
  const client = await pool.connect();
  let open = false;
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    open = true;
    const tables = await describeTables(client);
    const header: BackupHeader = {
      app: 'ScrumDrop',
      createdAt: new Date().toISOString(),
      createdBy,
      migrations: await appliedMigrations(client),
      tables: [],
    };
    for (const table of tables) {
      const { rows } = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${quote(table.name)}`);
      header.tables.push({ name: table.name, columns: table.columns, rows: rows[0]!.n });
    }
    yield BACKUP_MAGIC + '\n' + JSON.stringify(header) + '\n';

    for (const table of tables) {
      yield '#' + table.name + '\n';
      const columns = table.columns.map(quote).join(', ');
      const order = table.primaryKey.length ? table.primaryKey.map(quote).join(', ') : 'ctid';
      await client.query(
        `DECLARE backup_rows NO SCROLL CURSOR FOR
         SELECT row_to_json(r)::text AS line FROM (SELECT ${columns} FROM ${quote(table.name)} ORDER BY ${order}) r`,
      );
      for (;;) {
        const { rows } = await client.query<{ line: string }>(`FETCH ${FETCH_ROWS} FROM backup_rows`);
        if (!rows.length) break;
        yield rows.map((row) => row.line).join('\n') + '\n';
      }
      await client.query('CLOSE backup_rows');
    }
    yield '#end\n';
    await client.query('COMMIT');
    open = false;
  } finally {
    if (open) await client.query('ROLLBACK').catch(() => {});
    client.release();
  }
}

const broken = (message: string) => new AppError(400, 'backup_invalid', `Файл резервной копии не подходит: ${message}`);

/** Читает строки файла: gzip распаковывается на лету, обычный текст тоже подходит. */
function lines(data: Buffer): AsyncIterable<string> {
  const gzip = data.length >= 2 && data[0] === 0x1f && data[1] === 0x8b;
  const source = Readable.from([data]);
  const input = gzip ? source.pipe(createGunzip()) : source;
  return createInterface({ input, crlfDelay: Infinity });
}

export interface RestoreResult {
  createdAt: string;
  tables: { name: string; rows: number }[];
}

/**
 * Восстановление: в одной транзакции очищает все таблицы и загружает строки из файла.
 * Любая ошибка — откат, база остаётся как была. Схема (набор миграций) должна совпадать.
 */
export async function restoreBackup(data: Buffer): Promise<RestoreResult> {
  const iterator = lines(data)[Symbol.asyncIterator]();
  const next = async () => {
    try {
      const { value, done } = await iterator.next();
      return done ? null : value;
    } catch {
      throw broken('не удалось распаковать — файл повреждён или это не gzip');
    }
  };

  if ((await next())?.replace(/^﻿/, '') !== BACKUP_MAGIC) throw broken('это не резервная копия ScrumDrop');
  let header: BackupHeader;
  try {
    header = JSON.parse((await next()) ?? '');
  } catch {
    throw broken('повреждён заголовок');
  }
  if (header?.app !== 'ScrumDrop' || !Array.isArray(header.tables) || !Array.isArray(header.migrations)) {
    throw broken('повреждён заголовок');
  }

  const client = await pool.connect();
  let open = false;
  try {
    await client.query('BEGIN');
    open = true;
    await client.query('SELECT pg_advisory_xact_lock($1)', [BACKUP_LOCK]);

    // Схема должна быть той же версии: иначе столбцы и ограничения могут не совпасть.
    const migrations = await appliedMigrations(client);
    const missing = migrations.filter((m) => !header.migrations.includes(m));
    const extra = header.migrations.filter((m) => !migrations.includes(m));
    if (missing.length || extra.length) {
      throw new AppError(
        409,
        'backup_version_mismatch',
        'Копия сделана на другой версии сайта' +
          (extra.length ? `: в копии есть миграции, которых нет здесь (${extra.join(', ')}) — сначала обновите сайт` : '') +
          (missing.length ? `${extra.length ? ';' : ':'} здесь есть миграции, которых не было в копии (${missing.join(', ')})` : '') +
          '. Восстанавливайте копию на той же версии сайта.',
      );
    }

    const tables = await describeTables(client);
    const known = new Map(tables.map((t) => [t.name, t]));
    const expected = new Map<string, BackupTable>();
    for (const t of header.tables) {
      const table = known.get(t?.name);
      if (!table) throw broken(`неизвестная таблица ${String(t?.name)}`);
      if (!Array.isArray(t.columns) || t.columns.some((c) => !table.columns.includes(c))) {
        throw broken(`столбцы таблицы ${table.name} не совпадают со схемой`);
      }
      if (!Number.isInteger(t.rows) || t.rows < 0) throw broken(`неверное число строк в таблице ${table.name}`);
      expected.set(table.name, t);
    }
    const absent = tables.filter((t) => !expected.has(t.name)).map((t) => t.name);
    if (absent.length) throw broken(`нет таблиц ${absent.join(', ')}`);

    // Очищаем всё разом (вместе с сессиями), счётчики id — с нуля; дальше их выставим по данным.
    await client.query(`TRUNCATE ${[...tables.map((t) => t.name), 'sessions'].map(quote).join(', ')} RESTART IDENTITY`);

    const loaded = new Map<string, number>();
    let current: TableInfo | null = null;
    let batch: string[] = [];
    let batchChars = 0;
    const flush = async () => {
      if (!current || !batch.length) return;
      const columns = expected.get(current.name)!.columns.map(quote).join(', ');
      try {
        await client.query(
          `INSERT INTO ${quote(current.name)} (${columns}) OVERRIDING SYSTEM VALUE
           SELECT ${columns} FROM jsonb_populate_recordset(NULL::${quote(current.name)}, $1::jsonb)`,
          ['[' + batch.join(',') + ']'],
        );
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw broken(`не удалось загрузить строки таблицы ${current.name} (${reason})`);
      }
      loaded.set(current.name, (loaded.get(current.name) ?? 0) + batch.length);
      batch = [];
      batchChars = 0;
    };

    let finished = false;
    for (let line = await next(); line !== null; line = await next()) {
      if (finished) {
        if (line.trim()) throw broken('после метки конца есть лишние данные');
        continue;
      }
      if (line.startsWith('#')) {
        await flush();
        const name = line.slice(1).trim();
        if (name === 'end') {
          finished = true;
          current = null;
          continue;
        }
        current = expected.has(name) ? known.get(name)! : null;
        if (!current) throw broken(`неизвестная таблица ${name}`);
        if (loaded.has(name)) throw broken(`таблица ${name} встречается дважды`);
        loaded.set(name, 0);
        continue;
      }
      if (!line.trim()) continue;
      if (!current) throw broken('строка данных вне таблицы');
      batch.push(line);
      batchChars += line.length;
      if (batch.length >= INSERT_ROWS || batchChars >= INSERT_CHARS) await flush();
    }
    if (!finished) throw broken('файл обрывается — скачайте копию заново');

    for (const [name, table] of expected) {
      if ((loaded.get(name) ?? 0) !== table.rows) {
        throw broken(`в таблице ${name} ${loaded.get(name) ?? 0} строк вместо ${table.rows} — файл неполный`);
      }
    }

    // Новые записи должны получать id после восстановленных.
    for (const table of tables) {
      for (const column of table.identity) {
        await client.query(
          `SELECT setval(pg_get_serial_sequence($1, $2), COALESCE((SELECT max(${quote(column)}) FROM ${quote(table.name)}), 0) + 1, false)`,
          [quote(table.name), column],
        );
      }
    }

    await client.query('COMMIT');
    open = false;
    return {
      createdAt: String(header.createdAt ?? ''),
      tables: [...expected.values()].map((t) => ({ name: t.name, rows: t.rows })),
    };
  } finally {
    if (open) await client.query('ROLLBACK').catch(() => {});
    client.release();
  }
}

/** Восстановление по запросу администратора: после успеха сообщает остальным модулям через шину. */
export async function restoreDatabase(data: Buffer, restoredBy: string | null): Promise<RestoreResult> {
  const result = await restoreBackup(data);
  const rows = result.tables.reduce((sum, t) => sum + t.rows, 0);
  await events.emit('backup:restored', { createdAt: result.createdAt, restoredBy, rows });
  return result;
}
