import { randomInt } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { simulateMine } from '../../../frontend/mine-engine.mjs';
import { checkStake, createBet, findRequest, getBalance, getGame, settleBet } from '../casino/bets.ts';
import { withTransaction } from '../db.ts';
import { parse, requestIdSchema } from '../http.ts';
import { auth } from '../session.ts';

const throwSchema = z.object({ aim: z.number().min(0.5).max(7.5), requestId: requestIdSchema });
type MineResult = { seed: number; aim: number };

export const mineRouter = Router();
mineRouter.post('/throw', async (req, res) => {
  const { userId } = auth(res);
  const { requestId, aim } = parse(throwSchema, req.body);
  const stake = { amount: 500, requestId };
  const result = await withTransaction(async db => {
    const balance = await getBalance(db, userId, true);
    const game = await getGame(db, 'minedrop');
    const existing = await findRequest<MineResult>(db, userId, game, stake);
    if (existing) return { ...existing.result_data, payout: existing.payout, balance, repeated: true };
    checkStake(game, stake.amount, balance);
    const seed = randomInt(2 ** 32);
    const payout = simulateMine(seed, aim);
    const started = await createBet(db, userId, game, stake, { seed, aim });
    const finalBalance = await settleBet(db, started.bet, payout) ?? started.balance;
    return { seed, aim, payout, balance: finalBalance, repeated: false };
  });
  res.status(result.repeated ? 200 : 201).json(result);
});
