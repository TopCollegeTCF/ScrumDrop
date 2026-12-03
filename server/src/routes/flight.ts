import { randomInt } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { launchCost, simulateFlight } from '../../../shared/games/flight-engine.mjs';
import { checkStake, createBet, findRequest, getBalance, getGame, settleBet } from '../casino/bets.ts';
import { withTransaction } from '../storage/db.ts';
import { HttpError, parse, requestIdSchema } from '../http.ts';
import { auth } from '../accounts/session.ts';

const request = z.object({ requestId: requestIdSchema });
type Flight = { seed: number };
export const flightRouter = Router();

flightRouter.post('/start', async (req, res) => {
  const { userId } = auth(res);
  const { requestId } = parse(request, req.body);
  const result = await withTransaction(async db => {
    const balance = await getBalance(db, userId, true);
    const game = await getGame(db, 'flight');
    const stake = { amount: launchCost, requestId };
    const existing = await findRequest<Flight>(db, userId, game, stake);
    if (existing) return { ...existing.result_data, requestId, balance, repeated: true };
    // После перезагрузки продолжаем оплаченный полёт без нового списания.
    const { rows: [pending] } = await db.query<{ request_id: string; result_data: Flight }>(
      "SELECT request_id, result_data FROM bets WHERE user_id = $1 AND game_id = $2 AND status = 'pending' LIMIT 1",
      [userId, game.id],
    );
    if (pending) return { ...pending.result_data, requestId: pending.request_id, balance, repeated: true };
    checkStake(game, launchCost, balance);
    const seed = randomInt(2 ** 32);
    const started = await createBet(db, userId, game, stake, { seed });
    return { seed, requestId, balance: started.balance, repeated: false };
  });
  res.status(result.repeated ? 200 : 201).json(result);
});

flightRouter.post('/finish', async (req, res) => {
  const { userId } = auth(res);
  const { requestId } = parse(request, req.body);
  const result = await withTransaction(async db => {
    const balance = await getBalance(db, userId, true);
    const game = await getGame(db, 'flight');
    const bet = await findRequest<Flight>(db, userId, game, { amount: launchCost, requestId });
    if (!bet) throw new HttpError(404, 'flight_not_found', 'Полёт не найден');
    if (bet.status !== 'pending') return { balance, payout: bet.payout };
    const payout = simulateFlight(bet.result_data.seed);
    return { balance: await settleBet(db, bet, payout) ?? balance, payout };
  });
  res.json(result);
});
