import { withTransaction, type Queryable } from '../../infrastructure/db.ts';
import { AppError } from '../../core/errors.ts';
import { checkStake, createBet, findRequest, getBalance, getGame, limits, settleBet, type BetRow, type Stake } from './bets.ts';
import { multiplierAt, rocketRules, rollCrashMultiplier, timeToMultiplier } from '../../domain/casino/rocket.ts';

const roomLock = 7_240_002;

interface Round {
  id: number;
  launch_at: Date;
  crash_at: Date;
  crash_multiplier: number;
  closed_at: Date | null;
}

interface FlightResult {
  cashoutMultiplier?: number;
  automatic?: boolean;
}

type FlightBet = BetRow<FlightResult>;
type FlightStake = Stake & { roundId: number; autoMultiplier?: number };

async function lockRoom(db: Queryable) {
  await db.query('SELECT pg_advisory_xact_lock($1)', [roomLock]);
  const { rows: [clock] } = await db.query<{ now: Date }>('SELECT clock_timestamp() AS now');
  return clock!.now.getTime();
}

function phaseAt(round: Round, now: number) {
  if (round.closed_at) return 'crashed';
  return now < round.launch_at.getTime() ? 'betting' : 'flying';
}

const nextRoundAt = (closedAt: Date) => closedAt.getTime() + rocketRules.explosionMs;

async function creditFlight(db: Queryable, bet: FlightBet, multiplier: number, automatic: boolean) {
  bet.result_data = { cashoutMultiplier: multiplier, automatic };
  await settleBet(db, bet, Math.floor(bet.amount * multiplier / 100));
}

async function advanceRoom(db: Queryable, now: number) {
  const { rows: [latest] } = await db.query<Round>('SELECT * FROM rocket_rounds ORDER BY id DESC LIMIT 1');
  if (!latest || (latest.closed_at && now >= nextRoundAt(latest.closed_at))) {
    const launchAt = now + rocketRules.betWindowMs;
    const crashMultiplier = rollCrashMultiplier();
    const crashAt = launchAt + timeToMultiplier(crashMultiplier);
    const { rows: [created] } = await db.query<Round>(
      'INSERT INTO rocket_rounds (launch_at, crash_at, crash_multiplier) VALUES ($1, $2, $3) RETURNING *',
      [new Date(launchAt), new Date(crashAt), crashMultiplier],
    );
    return created!;
  }
  if (latest.closed_at || now < latest.launch_at.getTime()) return latest;

  const crashed = now >= latest.crash_at.getTime();
  const elapsed = now - latest.launch_at.getTime();
  const multiplier = multiplierAt(elapsed);
  // При просроченном тике сначала начисляем автостопы, достигнутые до краша.
  const { rows: ready } = await db.query<FlightBet>(
    `SELECT * FROM bets WHERE rocket_round_id = $1 AND status = 'pending'
       AND (bet_data->>'autoMultiplier')::integer <= $2 ORDER BY user_id`,
    [latest.id, Math.min(multiplier, latest.crash_multiplier - 1)],
  );
  for (const bet of ready) await creditFlight(db, bet, Number(bet.bet_data.autoMultiplier), true);

  if (crashed) {
    await db.query("UPDATE bets SET status = 'lost', settled_at = clock_timestamp() WHERE rocket_round_id = $1 AND status = 'pending'", [latest.id]);
    const { rows: [closed] } = await db.query<{ closed_at: Date }>(
      'UPDATE rocket_rounds SET closed_at = clock_timestamp() WHERE id = $1 RETURNING closed_at', [latest.id],
    );
    latest.closed_at = closed!.closed_at;
  }
  return latest;
}

export function startRocketClock() {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await withTransaction(async (db) => {
        const now = await lockRoom(db);
        await advanceRoom(db, now);
      });
    } catch (error) {
      console.error('Ракета: не удалось обновить общий раунд', error);
    } finally {
      running = false;
    }
  };
  void tick();
  const timer = setInterval(tick, 250).unref();
  return () => clearInterval(timer);
}

function betView(bet: FlightBet) {
  return {
    id: bet.id, amount: bet.amount, payout: bet.payout, status: bet.status,
    multiplier: bet.result_data.cashoutMultiplier ?? null, automatic: bet.result_data.automatic ?? false,
  };
}

async function ownBet(db: Queryable, roundId: number, userId: number) {
  const { rows: [bet] } = await db.query<FlightBet>('SELECT * FROM bets WHERE rocket_round_id = $1 AND user_id = $2', [roundId, userId]);
  return bet;
}

export function getRocket(userId?: number) {
  return withTransaction(async (db) => {
    const now = await lockRoom(db);
    const game = await getGame(db, 'rocket');
    const round = await advanceRoom(db, now);
    const phase = phaseAt(round, now);
    const { rows: history } = await db.query<{ id: number; multiplier: number }>(
      'SELECT id, crash_multiplier AS multiplier FROM rocket_rounds WHERE closed_at IS NOT NULL ORDER BY id DESC LIMIT 24',
    );
    const { rows: roster } = await db.query<FlightBet & { name: string; total: number; total_staked: number }>(
      `SELECT b.*, coalesce(u.display_name, u.username) AS name,
              count(*) OVER () AS total, (sum(b.amount) OVER ())::bigint AS total_staked
         FROM bets b JOIN users u ON u.id = b.user_id WHERE b.rocket_round_id = $1
        ORDER BY b.created_at, b.id LIMIT 50`, [round.id],
    );
    const mine = userId === undefined ? undefined : roster.find((bet) => bet.user_id === userId) ?? await ownBet(db, round.id, userId);
    const balance = userId === undefined ? null : await getBalance(db, userId);

    return {
      ...limits(game), balance, serverNow: now, rules: rocketRules, history,
      round: {
        id: round.id, phase, launchAt: round.launch_at.getTime(),
        ...(round.closed_at ? { crashMultiplier: round.crash_multiplier, nextAt: nextRoundAt(round.closed_at) } : {}),
      },
      players: roster.map((bet) => ({ ...betView(bet), name: bet.name, mine: bet.user_id === userId })),
      playerCount: roster[0]?.total ?? 0, totalStaked: roster[0]?.total_staked ?? 0,
      myBet: mine ? { ...betView(mine), autoMultiplier: mine.bet_data.autoMultiplier ?? null } : null,
    };
  });
}

export function placeRocketBet(userId: number, stake: FlightStake) {
  return withTransaction(async (db) => {
    const now = await lockRoom(db);
    const game = await getGame(db, 'rocket');
    const round = await advanceRoom(db, now);
    const balance = await getBalance(db, userId, true);
    const autoMultiplier = stake.autoMultiplier ?? null;
    const existing = await findRequest<FlightResult>(db, userId, game, stake);
    if (existing) {
      if (existing.rocket_round_id !== stake.roundId || existing.bet_data.autoMultiplier !== autoMultiplier) {
        throw new AppError(409, 'request_id_reused', 'Этот идентификатор уже использован для другой ставки');
      }
      return { balance, bet: betView(existing), repeated: true };
    }
    if (round.id !== stake.roundId || phaseAt(round, now) !== 'betting') {
      throw new AppError(409, 'rocket_betting_closed', 'Приём ставок закрыт. Дождитесь следующего раунда.');
    }
    checkStake(game, stake.amount, balance);
    if (await ownBet(db, round.id, userId)) throw new AppError(409, 'rocket_already_bet', 'В этом раунде у вас уже есть ставка.');
    const started = await createBet<FlightResult>(db, userId, game, stake, {}, { roundId: round.id, autoMultiplier });
    return { balance: started.balance, bet: betView(started.bet), repeated: false };
  });
}

export function cashOutRocket(userId: number, roundId: number) {
  return withTransaction(async (db) => {
    const now = await lockRoom(db);
    const round = await advanceRoom(db, now);
    const bet = await ownBet(db, roundId, userId);
    if (!bet) throw new AppError(404, 'round_not_found', 'Ставка не найдена');
    if (bet.status === 'pending') {
      if (round.id !== roundId || phaseAt(round, now) !== 'flying') throw new AppError(409, 'rocket_countdown', 'Ракета ещё на старте');
      await creditFlight(db, bet, multiplierAt(now - round.launch_at.getTime()), false);
    }
    return { balance: await getBalance(db, userId), bet: betView(bet) };
  });
}
