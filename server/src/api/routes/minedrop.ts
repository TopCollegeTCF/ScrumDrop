import { Router } from 'express';
import { z } from 'zod';
import { throwMine } from '../../application/casino/mine-service.ts';
import { parse, requestIdSchema } from '../../core/validation.ts';
import { auth } from '../middleware/session.ts';

const throwSchema = z.object({ count: z.number().int().min(1).max(5).default(1), aim: z.number().min(0.5).max(7.5), requestId: requestIdSchema });

export const mineRouter = Router();
mineRouter.post('/throw', async (req, res) => {
  const { userId } = auth(res);
  const result = await throwMine(userId, parse(throwSchema, req.body));
  res.status(result.repeated ? 200 : 201).json(result);
});
