// /api/wallet — баланс, журнал, пополнения.
import { Router } from 'express';
import { z } from 'zod';
import { config } from '../../core/config.ts';
import { parse, requestIdSchema } from '../../core/validation.ts';
import { assertTopUpEnabled, getWallet, listTopUps, topUp } from '../../application/wallet/wallet-service.ts';
import { auth } from '../middleware/session.ts';

export const walletRouter = Router();

const topUpSchema = z.object({
  amount: z
    .number({ error: 'Укажите сумму пополнения' })
    .int('Сумма — целое число монет')
    .min(1, 'Сумма должна быть больше нуля')
    .max(config.topUpMax, `За один раз можно пополнить не больше ${config.topUpMax} монет`),
  requestId: requestIdSchema,
});

/** GET /api/wallet — баланс, настройки пополнения и последние операции журнала. */
walletRouter.get('/', async (_req, res) => {
  res.json(await getWallet(auth(res).userId));
});

/** GET /api/wallet/top-ups — история пополнений и начислений администратора. */
walletRouter.get('/top-ups', async (_req, res) => {
  res.json(await listTopUps(auth(res).userId));
});

/** POST /api/wallet/top-up — демо-пополнение; повтор с тем же requestId не начисляет второй раз. */
walletRouter.post('/top-up', async (req, res) => {
  const { userId } = auth(res);
  assertTopUpEnabled(); // выключенное пополнение — 403 раньше, чем ошибки в теле запроса
  const result = await topUp(userId, parse(topUpSchema, req.body));
  res.status(result.repeated ? 200 : 201).json(result);
});
