// «Полёт»: оплата запуска и расчёт выигрыша по общему с фронтендом движку.
import { randomInt } from 'node:crypto';
import { launchCost, simulateFlight } from '../../../../shared/games/flight-engine.mjs';
import { AppError } from '../../core/errors.ts';
import { withTransaction } from '../../infrastructure/db.ts';
import { checkStake, createBet, findRequest, getBalance, getGame, settleBet } from './bets.ts';

type Flight = { seed: number };

export type FlightStart = { seed: number; requestId: string; balance: number; repeated: boolean };

/** Списывает стоимость запуска и выдаёт seed. Повтор и незавершённый полёт не списывают второй раз. */
export function startFlight(userId: number, requestId: string): Promise<FlightStart> {
  return withTransaction(async db => {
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
}

/** Завершает полёт: сервер сам пересчитывает результат по seed. */
export function finishFlight(userId: number, requestId: string): Promise<{ balance: number; payout: number }> {
  return withTransaction(async db => {
    const balance = await getBalance(db, userId, true);
    const game = await getGame(db, 'flight');
    const bet = await findRequest<Flight>(db, userId, game, { amount: launchCost, requestId });
    if (!bet) throw new AppError(404, 'flight_not_found', 'Полёт не найден');
    if (bet.status !== 'pending') return { balance, payout: bet.payout };
    const payout = simulateFlight(bet.result_data.seed);
    return { balance: await settleBet(db, bet, payout) ?? balance, payout };
  });
}
