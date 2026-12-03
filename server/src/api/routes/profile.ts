// /api/me и /api/games/reaction — профиль текущего игрока.
import { Router } from 'express';
import { z } from 'zod';
import { parse } from '../../core/validation.ts';
import { getUserProfile } from '../../application/users/profile.ts';
import { getGameHistory, recordReaction, updateProfile } from '../../application/users/profile-service.ts';
import { auth } from '../middleware/session.ts';

// Роутер монтируется в корень /api, поэтому вход проверяется в каждом обработчике (auth(res)),
// а не через router.use — иначе 401 получали бы и чужие маршруты, например /api/cases.
export const profileRouter = Router();

const profilePatchSchema = z
  .object({
    displayName: z.string().trim().min(1, 'Введите имя игрока').max(24, 'Имя — не длиннее 24 символов').optional(),
    avatar: z.string().regex(/^[a-z0-9_]{1,64}$/, 'Такой аватарки нет').optional(),
  })
  .refine((body) => body.displayName !== undefined || body.avatar !== undefined, 'Нечего сохранять');

const reactionSchema = z.object({
  timeMs: z
    .number({ error: 'timeMs — время реакции в миллисекундах' })
    .int('timeMs — целое число')
    .min(1, 'Слишком маленькое время')
    .max(60_000, 'Слишком большое время'),
});

/** GET /api/me — профиль текущего игрока. */
profileRouter.get('/me', async (_req, res) => {
  res.json({ user: await getUserProfile(auth(res).userId) });
});

/** GET /api/me/game-history — история ставок и покерных раздач. */
profileRouter.get('/me/game-history', async (_req, res) => {
  res.json(await getGameHistory(auth(res).userId));
});

/** PATCH /api/me — имя игрока и аватарка (код кейса из каталога). */
profileRouter.patch('/me', async (req, res) => {
  const { userId } = auth(res);
  await updateProfile(userId, parse(profilePatchSchema, req.body));
  res.json({ user: await getUserProfile(userId) });
});

/** POST /api/games/reaction — результат «Теста реакции»; сохраняется, если это рекорд. */
profileRouter.post('/games/reaction', async (req, res) => {
  const { timeMs } = parse(reactionSchema, req.body);
  res.json(await recordReaction(auth(res).userId, timeMs));
});
