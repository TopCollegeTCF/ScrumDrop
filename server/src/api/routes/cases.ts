// /api/cases — каталог и открытие кейсов.
import { Router } from 'express';
import { z } from 'zod';
import { parse, requestIdSchema } from '../../core/validation.ts';
import { getPublicCase, listPublicCases, openCase } from '../../application/cases/cases-service.ts';
import { auth } from '../middleware/session.ts';

export const casesRouter = Router();

const openSchema = z.object({ requestId: requestIdSchema.optional(), count: z.number().int().min(1).max(5).default(1) });

/** GET /api/cases — каталог: цена, картинка, предметы, редкость и шанс (кэш Redis). */
casesRouter.get('/', async (_req, res) => {
  res.json({ cases: await listPublicCases() });
});

/** GET /api/cases/:code — один кейс из того же кэша. */
casesRouter.get('/:code', async (req, res) => {
  res.json({ case: await getPublicCase(req.params.code) });
});

/** POST /api/cases/:code/open — открыть кейс; повтор с тем же requestId не списывает монеты второй раз. */
casesRouter.post('/:code/open', async (req, res) => {
  const { userId } = auth(res);
  const result = await openCase(userId, req.params.code, parse(openSchema, req.body));
  res.status(result.repeated ? 200 : 201).json(result);
});
