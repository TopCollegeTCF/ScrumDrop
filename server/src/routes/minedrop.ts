import { randomInt } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { simulateMine, throwCost } from '../../../shared/games/mine-engine.mjs';
import { checkStake, createBet, findRequest, getBalance, getGame, settleBet } from '../casino/bets.ts';
import { withTransaction } from '../storage/db.ts';
import { parse, requestIdSchema } from '../http.ts';
import { auth } from '../accounts/session.ts';

const throwSchema = z.object({ count: z.number().int().min(1).max(5).default(1), aim: z.number().min(0.5).max(7.5), requestId: requestIdSchema });
type MineResult = { count?: number; seed: number; aim: number };

export const mineRouter = Router();
mineRouter.post('/throw', async (req, res) => {
  const { userId } = auth(res);
  const { requestId, aim, count } = parse(throwSchema, req.body);
  const stake = { amount: throwCost(count), requestId };
  const result = await withTransaction(async db => {
    const balance = await getBalance(db, userId, true);
    const game = await getGame(db, 'minedrop');
    const existing = await findRequest<MineResult>(db, userId, game, stake);
    if (existing) return { ...existing.result_data, payout: existing.payout, balance, repeated: true };
    checkStake(game, stake.amount, balance);
    const seed = randomInt(2 ** 32);
    const payout = simulateMine(seed, aim, count);
    const started = await createBet(db, userId, game, stake, { seed, aim, count });
    const finalBalance = await settleBet(db, started.bet, payout) ?? started.balance;
    return { seed, aim, count, payout, balance: finalBalance, repeated: false };
  });
  res.status(result.repeated ? 200 : 201).json(result);
});
