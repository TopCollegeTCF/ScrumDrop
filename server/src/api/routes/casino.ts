import { Router } from 'express';
import { z } from 'zod';
import { getSlots, spinSlots } from '../../application/casino/slots-service.ts';
import { rocketRules } from '../../domain/casino/rocket.ts';
import { cashOutRocket, getRocket, placeRocketBet } from '../../application/casino/rocket-room.ts';
import { parse, requestIdSchema } from '../../core/validation.ts';
import { auth, getAuth } from '../middleware/session.ts';

const stakeSchema = z.object({
  amount: z.number({ error: 'Укажите сумму ставки' }).int('Ставка — целое число монет').min(1),
  requestId: requestIdSchema,
});
const cashoutSchema = z.object({ roundId: z.number().int().min(1) });
const rocketStakeSchema = stakeSchema.extend(cashoutSchema.shape).extend({
  autoMultiplier: z.number().int().min(101).max(rocketRules.maxMultiplier - 1).optional(),
});

export const slotsRouter = Router();
slotsRouter.get('/', async (_req, res) => {
  res.json(await getSlots(auth(res).userId));
});
slotsRouter.post('/spin', async (req, res) => {
  const userId = auth(res).userId;
  const result = await spinSlots(userId, parse(stakeSchema, req.body));
  res.status(result.repeated ? 200 : 201).json(result);
});

export const rocketRouter = Router();
rocketRouter.get('/', async (_req, res) => {
  res.json(await getRocket(getAuth(res)?.userId));
});
rocketRouter.post('/bet', async (req, res) => {
  const userId = auth(res).userId;
  const result = await placeRocketBet(userId, parse(rocketStakeSchema, req.body));
  res.status(result.repeated ? 200 : 201).json(result);
});
rocketRouter.post('/cashout', async (req, res) => {
  const userId = auth(res).userId;
  const { roundId } = parse(cashoutSchema, req.body);
  res.json(await cashOutRocket(userId, roundId));
});
