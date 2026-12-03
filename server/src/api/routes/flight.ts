import { Router } from 'express';
import { z } from 'zod';
import { finishFlight, startFlight } from '../../application/casino/flight-service.ts';
import { parse, requestIdSchema } from '../../core/validation.ts';
import { auth } from '../middleware/session.ts';

const request = z.object({ requestId: requestIdSchema });
export const flightRouter = Router();

flightRouter.post('/start', async (req, res) => {
  const { userId } = auth(res);
  const { requestId } = parse(request, req.body);
  const result = await startFlight(userId, requestId);
  res.status(result.repeated ? 200 : 201).json(result);
});

flightRouter.post('/finish', async (req, res) => {
  const { userId } = auth(res);
  const { requestId } = parse(request, req.body);
  res.json(await finishFlight(userId, requestId));
});
