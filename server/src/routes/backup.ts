// Резервные копии базы в админ-панели — только для главного администратора (users.is_main_admin).
//
//   GET  /api/admin/backup                   — сводка: таблицы, число строк, размер базы
//   GET  /api/admin/backup/download          — скачать копию (.gz)
//   POST /api/admin/backup/restore?confirm=restore — загрузить копию вместо текущих данных
//
// Маршруты подключены внутри adminRouter: сначала проверяется роль admin, затем — главный ли это администратор.

import express, { Router } from 'express';
import type { RequestHandler } from 'express';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { backupInfo, exportBackup, restoreBackup } from '../storage/backup.ts';
import { config } from '../config.ts';
import { pool } from '../storage/db.ts';
import { HttpError } from '../http.ts';
import { auth } from '../accounts/session.ts';
import { invalidateCasesCache } from './cases.ts';

export const backupRouter = Router();

/** Пропускает только главного администратора. */
export const requireMainAdmin: RequestHandler = async (_req, res, next) => {
  const { userId } = auth(res);
  const { rows } = await pool.query<{ is_main_admin: boolean }>(`SELECT is_main_admin FROM users WHERE id = $1`, [userId]);
  if (!rows[0]?.is_main_admin) {
    throw new HttpError(403, 'main_admin_only', 'Резервные копии доступны только главному администратору');
  }
  next();
};

backupRouter.use(requireMainAdmin);

async function username(userId: number): Promise<string | null> {
  const { rows } = await pool.query<{ username: string }>(`SELECT username FROM users WHERE id = $1`, [userId]);
  return rows[0]?.username ?? null;
}

/** GET /api/admin/backup — что попадёт в копию. */
backupRouter.get('/', async (_req, res) => {
  res.json({ ...(await backupInfo()), maxUploadMb: config.backupMaxMb });
});

/** GET /api/admin/backup/download — копия всей базы (кроме сессий) одним gzip-файлом. */
backupRouter.get('/download', async (_req, res) => {
  const who = await username(auth(res).userId);
  const rows = exportBackup(who);
  // Первую часть читаем до отправки заголовков: если база недоступна, вернём обычную ошибку JSON.
  const first = await rows.next();
  const stamp = new Date().toISOString().slice(0, 16).replace('T', '-').replace(':', '');
  res.setHeader('Content-Type', 'application/gzip');
  res.setHeader('Content-Disposition', `attachment; filename="scrumdrop-backup-${stamp}.gz"`);
  async function* all() {
    if (!first.done) yield first.value;
    yield* rows;
  }
  try {
    await pipeline(Readable.from(all()), createGzip(), res);
    console.log(`Резервная копия базы скачана администратором ${who ?? '?'}.`);
  } catch (error) {
    // Заголовки уже ушли — оборванный файл не пройдёт проверку при восстановлении (нет метки #end).
    console.error('Резервная копия: выгрузка прервана', error instanceof Error ? error.message : error);
    res.destroy();
  }
});

const rawBody: RequestHandler = (req, res, next) => {
  express.raw({ type: () => true, limit: `${config.backupMaxMb}mb` })(req, res, (error?: unknown) => {
    if ((error as { type?: string } | undefined)?.type === 'entity.too.large') {
      next(new HttpError(413, 'backup_too_large', `Файл больше ${config.backupMaxMb} МБ (настройка BACKUP_MAX_MB)`));
    } else next(error);
  });
};

/**
 * POST /api/admin/backup/restore?confirm=restore — тело запроса: файл копии (gzip или текст).
 * Все текущие данные заменяются данными из копии; все входы закрываются.
 */
backupRouter.post('/restore', rawBody, async (req, res) => {
  const who = await username(auth(res).userId);
  if (req.query.confirm !== 'restore') {
    throw new HttpError(400, 'confirm_required', 'Подтвердите восстановление: все текущие данные будут заменены');
  }
  if (!Buffer.isBuffer(req.body) || !req.body.length) {
    throw new HttpError(400, 'backup_missing', 'Выберите файл резервной копии');
  }
  const result = await restoreBackup(req.body);
  await invalidateCasesCache();
  console.log(
    `Резервная копия: база восстановлена администратором ${who ?? '?'} из копии от ${result.createdAt} ` +
      `(${result.tables.reduce((sum, t) => sum + t.rows, 0)} строк). Все сессии закрыты.`,
  );
  res.json({ restored: true, ...result });
});
