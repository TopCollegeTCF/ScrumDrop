// «Шахта»: бросок оплачивается и рассчитывается в одной транзакции.
import { randomInt } from 'node:crypto';
import { simulateMine, throwCost } from '../../../../shared/games/mine-engine.mjs';
import { withTransaction } from '../../infrastructure/db.ts';
import { checkStake, createBet, findRequest, getBalance, getGame, settleBet } from './bets.ts';

type MineResult = { count?: number; seed: number; aim: number };
export type MineThrow = { count: number; aim: number; requestId: string };

export function throwMine(userId: number, { requestId, aim, count }: MineThrow) {
  const stake = { amount: throwCost(count), requestId };
  return withTransaction(async db => {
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
}
