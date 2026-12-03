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
import { assertMainAdmin, usernameOf } from '../../application/admin/access.ts';
import { backupInfo, exportBackup, restoreDatabase } from '../../application/admin/backup.ts';
import { config } from '../../core/config.ts';
import { AppError } from '../../core/errors.ts';
import { auth } from '../middleware/session.ts';

export const backupRouter = Router();

/** Пропускает только главного администратора. */
export const requireMainAdmin: RequestHandler = async (_req, res, next) => {
  await assertMainAdmin(auth(res).userId);
  next();
};

backupRouter.use(requireMainAdmin);

/** GET /api/admin/backup — что попадёт в копию. */
backupRouter.get('/', async (_req, res) => {
  res.json({ ...(await backupInfo()), maxUploadMb: config.backupMaxMb });
});

/** GET /api/admin/backup/download — копия всей базы (кроме сессий) одним gzip-файлом. */
backupRouter.get('/download', async (_req, res) => {
  const who = await usernameOf(auth(res).userId);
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
      next(new AppError(413, 'backup_too_large', `Файл больше ${config.backupMaxMb} МБ (настройка BACKUP_MAX_MB)`));
    } else next(error);
  });
};

/**
 * POST /api/admin/backup/restore?confirm=restore — тело запроса: файл копии (gzip или текст).
 * Все текущие данные заменяются данными из копии; все входы закрываются.
 */
backupRouter.post('/restore', rawBody, async (req, res) => {
  const who = await usernameOf(auth(res).userId);
  if (req.query.confirm !== 'restore') {
    throw new AppError(400, 'confirm_required', 'Подтвердите восстановление: все текущие данные будут заменены');
  }
  if (!Buffer.isBuffer(req.body) || !req.body.length) {
    throw new AppError(400, 'backup_missing', 'Выберите файл резервной копии');
  }
  const result = await restoreDatabase(req.body, who);
  res.json({ restored: true, ...result });
});
