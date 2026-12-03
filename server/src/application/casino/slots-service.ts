import { pool, withTransaction, type Queryable } from '../../infrastructure/db.ts';
import { checkStake, createBet, findRequest, getBalance, getGame, limits, settleBet, summary, type BetRow, type Stake } from './bets.ts';
import { playSlots, slotBonusSpins, slotLines, slotScatterCount, slotSymbols, type SlotResult } from '../../domain/casino/slots.ts';

async function recentBets<Result>(db: Queryable, userId: number, gameId: number) {
  const { rows } = await db.query<BetRow<Result>>(
    `SELECT * FROM bets WHERE user_id = $1 AND game_id = $2 AND status IN ('won', 'lost')
     ORDER BY created_at DESC, id DESC LIMIT 8`, [userId, gameId],
  );
  return rows;
}

const slotView = (bet: BetRow<SlotResult>) => ({ ...summary(bet), result: bet.result_data });

export async function getSlots(userId: number) {
  const game = await getGame(pool, 'slots');
  const [balance, recent] = await Promise.all([getBalance(pool, userId), recentBets<SlotResult>(pool, userId, game.id)]);
  return {
    ...limits(game), balance, latest: recent[0] ? slotView(recent[0]) : null,
    history: recent.map((bet) => ({
      ...summary(bet),
      bonus: bet.result_data.bonus,
      grids: bet.result_data.spins.map((spin) => spin.grid),
    })),
    rules: { lines: slotLines, symbols: slotSymbols.map(({ code, multiplier }) => ({ code, multiplier })), bonusSpins: slotBonusSpins, scatterCount: slotScatterCount },
  };
}

export function spinSlots(userId: number, stake: Stake) {
  return withTransaction(async (db) => {
    const balance = await getBalance(db, userId, true);
    const game = await getGame(db, 'slots');
    const existing = await findRequest<SlotResult>(db, userId, game, stake);
    if (existing) return { balance, round: slotView(existing), repeated: true };
    checkStake(game, stake.amount, balance);

    const result = playSlots(stake.amount);
    const started = await createBet(db, userId, game, stake, result);
    const updatedBalance = (await settleBet(db, started.bet, result.payout)) ?? started.balance;
    return { balance: updatedBalance, round: slotView(started.bet), repeated: false };
  });
}
