import { moveBetCoins, type Queryable } from '../../infrastructure/db.ts';
import { AppError } from '../../core/errors.ts';

type GameCode = 'slots' | 'rocket' | 'minedrop' | 'flight';
export type Stake = { amount: number; requestId: string };
type Status = 'pending' | 'won' | 'lost' | 'void';

interface GameRow {
  id: number;
  min_bet: number;
  max_bet: number;
  is_active: boolean;
}

export interface BetRow<Result> {
  id: number;
  user_id: number;
  game_id: number;
  rocket_round_id: number | null;
  amount: number;
  payout: number;
  status: Status;
  created_at: Date;
  bet_data: Record<string, unknown>;
  result_data: Result;
}

export function limits(game: GameRow) {
  return { minBet: game.min_bet, maxBet: game.max_bet, isActive: game.is_active };
}

export function summary<Result>(row: BetRow<Result>) {
  return { id: row.id, amount: row.amount, payout: row.payout, status: row.status, createdAt: row.created_at };
}

export async function getGame(db: Queryable, code: GameCode) {
  const { rows: [game] } = await db.query<GameRow>(
    'SELECT id, min_bet, max_bet, is_active FROM games WHERE code = $1', [code],
  );
  if (!game) throw new AppError(503, 'game_not_configured', 'Игра пока недоступна');
  return game;
}

export async function getBalance(db: Queryable, userId: number, lock = false) {
  const { rows: [player] } = await db.query<{ balance: number }>(
    `SELECT balance FROM users WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [userId],
  );
  if (!player) throw new AppError(401, 'unauthorized', 'Войдите в аккаунт, чтобы продолжить');
  return player.balance;
}

export function checkStake(game: GameRow, amount: number, balance: number) {
  if (!game.is_active) throw new AppError(403, 'game_disabled', 'Игра временно отключена');
  if (amount < game.min_bet || amount > game.max_bet) {
    throw new AppError(400, 'invalid_bet', `Допустимая ставка — от ${game.min_bet} до ${game.max_bet} монет`);
  }
  if (amount > balance) throw new AppError(402, 'insufficient_funds', 'Недостаточно монет на балансе', { balance });
}

export async function findRequest<Result>(db: Queryable, userId: number, game: GameRow, stake: Stake) {
  const { rows: [bet] } = await db.query<BetRow<Result>>(
    'SELECT * FROM bets WHERE user_id = $1 AND request_id = $2', [userId, stake.requestId],
  );
  if (bet && (bet.game_id !== game.id || bet.amount !== stake.amount)) {
    throw new AppError(409, 'request_id_reused', 'Этот идентификатор уже использован для другой ставки');
  }
  return bet;
}

export async function createBet<Result>(db: Queryable, userId: number, game: GameRow, stake: Stake, result: Result,
  rocket?: { roundId: number; autoMultiplier: number | null }) {
  const { rows } = await db.query<BetRow<Result>>(
    `INSERT INTO bets (user_id, game_id, request_id, amount, result_data, rocket_round_id, bet_data)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
    [userId, game.id, stake.requestId, stake.amount, JSON.stringify(result), rocket?.roundId ?? null,
      JSON.stringify(rocket ? { autoMultiplier: rocket.autoMultiplier } : {})],
  );
  const bet = rows[0]!;
  const balance = await moveBetCoins(db, userId, bet.id, 'bet', -stake.amount);
  return { bet, balance };
}

export async function settleBet<Result>(db: Queryable, bet: BetRow<Result>, payout: number) {
  bet.payout = payout;
  bet.status = payout > 0 ? 'won' : 'lost';
  await db.query(
    'UPDATE bets SET payout = $2, status = $3, result_data = $4, settled_at = clock_timestamp() WHERE id = $1',
    [bet.id, payout, bet.status, JSON.stringify(bet.result_data)],
  );
  return payout ? moveBetCoins(db, bet.user_id, bet.id, 'win', payout) : null;
}
