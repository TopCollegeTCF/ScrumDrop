// Покерные комнаты в PostgreSQL: общие столы, деньги, история и серверные часы.
//
// Каждый запрос — одна транзакция БД:
//   1) блокируем строку комнаты (SELECT … FOR UPDATE) — игроки и часы меняют стол по очереди;
//   2) продвигаем игру к текущему моменту (ходы ботов, таймер, новая раздача) — domain/poker/room.ts;
//   3) применяем действие игрока;
//   4) выполняем эффекты: история раздач в poker_hands, расчёт ушедших через bets и transactions;
//   5) сохраняем стол и увеличиваем version.
// Порядок блокировок всегда «комната → игрок», поэтому взаимных блокировок нет.

import { moveBetCoins, pool, withTransaction } from '../../infrastructure/db.ts';
import type { Queryable } from '../../infrastructure/db.ts';
import { AppError } from '../../core/errors.ts';
import {
  addBot,
  addSeat,
  advanceRoom,
  createRoomState,
  leaveRoom,
  nextTickAt,
  playerAct,
  removeBot,
  ROOM_BOTS,
  ROOM_RULES,
  roomSummary,
  roomTableView,
  seatPlayer,
  setAway,
  type RoomEffect,
  type RoomState,
  type RoomTableView,
} from '../../domain/poker/room.ts';
import { activeSeat, alreadySeatedError, getGame, getPlayer, type GameRow } from './solo-service.ts';
import { checkCanSit, POKER_RULES } from '../../domain/poker/solo-session.ts';
import type { PlayerAction } from '../../domain/poker/types.ts';

interface RoomRow {
  id: number;
  name: string;
  status: 'open' | 'closed';
  version: number;
  state: RoomState;
}

export interface RoomResponse {
  /** Баланс монет вне стола. */
  balance: number;
  /** Часы сервера (мс): по ним клиент считает таймеры. */
  serverNow: number;
  room: RoomTableView & {
    id: number;
    name: string;
    version: number;
    ownerId: number | null;
    isOwner: boolean;
    closed: boolean;
    rules: RoomRules;
  };
  /** Этим запросом игрок встал из-за стола (или встанет после раздачи — pending). */
  left?: { pending: boolean; cashOut: number | null; profit: number | null };
  repeated?: boolean;
}

export interface RoomRules {
  minBuyIn: number;
  maxBuyIn: number;
  smallBlind: number;
  bigBlind: number;
  minSeats: number;
  maxSeats: number;
  maxBots: number;
  turnSeconds: number;
  isActive: boolean;
}

const rulesOf = (game: GameRow): RoomRules => ({
  minBuyIn: game.min_bet,
  maxBuyIn: game.max_bet,
  smallBlind: POKER_RULES.smallBlind,
  bigBlind: POKER_RULES.bigBlind,
  minSeats: ROOM_RULES.minSeats,
  maxSeats: ROOM_RULES.maxSeats,
  maxBots: Math.min(ROOM_BOTS.length, ROOM_RULES.maxSeats - 1),
  turnSeconds: ROOM_RULES.turnMs / 1000,
  isActive: game.is_active,
});

// ---------------------------------------------------------------------------
// Список и создание
// ---------------------------------------------------------------------------

/** GET /api/poker/rooms — открытые комнаты, правила и где сидит игрок. */
export async function listRooms(userId: number) {
  const [game, player, seat, rooms] = await Promise.all([
    getGame(pool),
    getPlayer(pool, userId, false),
    activeSeat(pool, userId),
    pool.query<{
      id: number;
      name: string;
      owner_name: string | null;
      slots: RoomState['slots'];
      hand_no: number;
      stage: RoomState['table']['stage'];
      created_at: Date;
    }>(
      `SELECT r.id, r.name, COALESCE(u.display_name, u.username) AS owner_name,
              r.state->'slots' AS slots, (r.state->'table'->>'handNo')::int AS hand_no,
              r.state->'table'->>'stage' AS stage, r.created_at
         FROM poker_rooms r
         LEFT JOIN users u ON u.id = r.owner_id
        WHERE r.status = 'open'
        ORDER BY r.created_at DESC, r.id DESC
        LIMIT 50`,
    ),
  ]);
  return {
    balance: player.balance,
    playerName: player.name,
    rules: rulesOf(game),
    /** Комната, где игрок сидит сейчас, или null. */
    currentRoomId: seat?.roomId ?? null,
    /** Игрок сидит за столом против ботов — в комнату сесть нельзя, пока не встанет. */
    soloSeated: seat !== null && seat.roomId === null,
    rooms: rooms.rows.map((r) => ({
      id: r.id,
      name: r.name,
      owner: r.owner_name,
      createdAt: r.created_at.toISOString(),
      ...roomSummary({ slots: r.slots, table: { handNo: r.hand_no, stage: r.stage } }),
    })),
  };
}

export interface CreateRoomInput {
  name?: string | undefined;
  seats: number;
  bots: number;
  buyIn: number;
  requestId: string;
}

/** POST /api/poker/rooms — создать комнату и сразу сесть за стол (место 0). */
export async function createRoom(userId: number, input: CreateRoomInput): Promise<RoomResponse> {
  return withTransaction(async (db) => {
    const player = await getPlayer(db, userId, true);
    const game = await getGame(db);
    const previous = await findRequest(db, userId, input.requestId, game, input.buyIn);
    if (previous) return { ...(await respondFor(db, previous, userId)), repeated: true };

    checkCanSit(input.buyIn, limitsOf(game), player.balance, (await activeSeat(db, userId)) !== null);
    const name = (input.name?.trim() || `Стол ${player.name}`).slice(0, ROOM_RULES.nameMaxLength).trim();
    const { rows } = await db.query<{ id: number }>(
      `INSERT INTO poker_rooms (name, owner_id, created_by) VALUES ($1, $2, $2) RETURNING id`,
      [name, userId],
    );
    const roomId = rows[0]!.id;
    const { betId, sessionId } = await takeBuyIn(db, userId, roomId, game, input.buyIn, input.requestId);
    const state = createRoomState({ userId, name: player.name, sessionId, betId, buyIn: input.buyIn }, input.seats, input.bots);
    const room: RoomRow = { id: roomId, name, status: 'open', version: 0, state };
    const now = Date.now();
    await refresh(db, room, game, now, true);
    return respond(db, room, userId, game, now);
  });
}

// ---------------------------------------------------------------------------
// Стол
// ---------------------------------------------------------------------------

/**
 * GET /api/poker/rooms/:id?since=N — стол глазами игрока или зрителя.
 * Если с версии since ничего не изменилось — null (клиенту отвечаем 204).
 */
export async function getRoom(roomId: number, userId: number, since?: number): Promise<RoomResponse | null> {
  const now = Date.now();
  // Быстрая проверка без блокировки: если стол не менялся и часам рано — отвечать нечего.
  if (since !== undefined) {
    const { rows } = await pool.query<{ version: number; next_tick_at: Date | null; status: string }>(
      `SELECT version, next_tick_at, status FROM poker_rooms WHERE id = $1`,
      [roomId],
    );
    const row = rows[0];
    if (!row) throw roomNotFound();
    const due = row.status === 'open' && row.next_tick_at !== null && row.next_tick_at.getTime() <= now;
    if (row.version === since && !due) return null;
  }
  return withTransaction(async (db) => {
    const room = await lockRoom(db, roomId);
    const game = await getGame(db);
    await refresh(db, room, game, now, false);
    if (since !== undefined && room.version === since) return null;
    return respond(db, room, userId, game, now);
  });
}

/** POST /api/poker/rooms/:id/join — сесть на свободное место (указанное или первое). */
export async function joinRoom(
  roomId: number,
  userId: number,
  input: { seat?: number | undefined; buyIn: number; requestId: string },
): Promise<RoomResponse> {
  return withTransaction(async (db) => {
    const room = await lockRoom(db, roomId);
    const player = await getPlayer(db, userId, true);
    const game = await getGame(db);
    const previous = await findRequest(db, userId, input.requestId, game, input.buyIn);
    if (previous) {
      if (previous.id !== roomId) {
        throw new AppError(409, 'request_id_reused', 'Этот requestId уже использован для другой операции');
      }
      return { ...(await respond(db, room, userId, game, Date.now())), repeated: true };
    }
    if (room.status === 'closed') throw new AppError(409, 'room_closed', 'Комната уже закрыта');

    const now = Date.now();
    await refresh(db, room, game, now, false);
    checkCanSit(input.buyIn, limitsOf(game), player.balance, (await activeSeat(db, userId)) !== null);
    const { betId, sessionId } = await takeBuyIn(db, userId, roomId, game, input.buyIn, input.requestId);
    seatPlayer(room.state, { userId, name: player.name, sessionId, betId, buyIn: input.buyIn }, input.seat);
    await refresh(db, room, game, now, true);
    return respond(db, room, userId, game, now);
  });
}

/** Ход игрока за общим столом. */
export async function roomAction(roomId: number, userId: number, action: PlayerAction) {
  return (await mutate(roomId, userId, (state) => playerAct(state, userId, action))).body;
}

/** «Отойти» или вернуться за стол. */
export async function roomAway(roomId: number, userId: number, away: boolean) {
  return (await mutate(roomId, userId, (state, now) => setAway(state, userId, away, now))).body;
}

/** Встать из-за стола: фишки — на баланс сразу или после текущей раздачи. */
export async function roomLeave(roomId: number, userId: number): Promise<RoomResponse> {
  let pending = false;
  const response = await mutate(roomId, userId, (state, _now, effects) => {
    pending = leaveRoom(state, userId, effects);
  });
  const mine = response.cashedOut;
  return {
    ...response.body,
    left: {
      // Фолд мог сразу закончить раздачу — тогда расчёт уже сделан.
      pending: pending && !mine,
      cashOut: mine ? mine.amount : null,
      profit: mine ? mine.amount - mine.buyIn : null,
    },
  };
}

/** Владелец: добавить пустое место. */
export async function roomAddSeat(roomId: number, userId: number) {
  return (await mutate(roomId, userId, (state) => void addSeat(state), { ownerOnly: true })).body;
}

/** Владелец: посадить бота (на указанное или первое свободное место). */
export async function roomAddBot(roomId: number, userId: number, seat?: number) {
  return (await mutate(roomId, userId, (state) => void addBot(state, seat), { ownerOnly: true })).body;
}

/** Владелец: убрать бота с места. */
export async function roomRemoveBot(roomId: number, userId: number, seat: number) {
  return (await mutate(roomId, userId, (state) => removeBot(state, seat), { ownerOnly: true })).body;
}

// ---------------------------------------------------------------------------
// Серверные часы
// ---------------------------------------------------------------------------

/**
 * Продвигает комнаты, где пора действовать: боты ходят и раздачи идут, даже если
 * никто из игроков сейчас не опрашивает сервер. Несколько копий сервера не мешают
 * друг другу: занятую комнату пропускаем (SKIP LOCKED).
 */
export function startPokerRoomsClock() {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const now = Date.now();
      const { rows } = await pool.query<{ id: number }>(
        `SELECT id FROM poker_rooms
          WHERE status = 'open' AND next_tick_at <= to_timestamp($1 / 1000.0)
          ORDER BY next_tick_at LIMIT 20`,
        [now],
      );
      for (const { id } of rows) {
        await withTransaction(async (db) => {
          const room = await lockRoom(db, id, true);
          if (!room || room.status !== 'open') return;
          await refresh(db, room, await getGame(db), Date.now(), false);
        }).catch((error) => console.error(`Покер: не удалось обновить комнату ${id}`, error));
      }
    } catch (error) {
      console.error('Покер: часы комнат', error);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, 400).unref();
  return () => clearInterval(timer);
}

// ---------------------------------------------------------------------------
// Внутренние шаги
// ---------------------------------------------------------------------------

const limitsOf = (game: GameRow) => ({ minBuyIn: game.min_bet, maxBuyIn: game.max_bet, isActive: game.is_active });
const roomNotFound = () => new AppError(404, 'room_not_found', 'Комната не найдена');

async function lockRoom(db: Queryable, roomId: number): Promise<RoomRow>;
async function lockRoom(db: Queryable, roomId: number, skipLocked: true): Promise<RoomRow | null>;
async function lockRoom(db: Queryable, roomId: number, skipLocked = false): Promise<RoomRow | null> {
  const { rows } = await db.query<RoomRow>(
    `SELECT id, name, status, version, state FROM poker_rooms WHERE id = $1 FOR UPDATE${skipLocked ? ' SKIP LOCKED' : ''}`,
    [roomId],
  );
  const room = rows[0];
  if (!room && !skipLocked) throw roomNotFound();
  return room ?? null;
}

/**
 * Общий путь изменения стола: блокировка, продвижение игры, действие, эффекты, сохранение.
 * cashedOut — расчёт этого игрока, если он случился в этом запросе.
 */
async function mutate(
  roomId: number,
  userId: number,
  change: (state: RoomState, now: number, effects: RoomEffect[]) => void,
  opts: { ownerOnly?: boolean } = {},
): Promise<{ body: RoomResponse; cashedOut: Extract<RoomEffect, { type: 'cashout' }> | undefined }> {
  return withTransaction(async (db) => {
    const room = await lockRoom(db, roomId);
    const game = await getGame(db);
    if (room.status === 'closed') throw new AppError(409, 'room_closed', 'Комната уже закрыта');
    const now = Date.now();
    const before = await refresh(db, room, game, now, false);
    if (opts.ownerOnly && room.state.ownerId !== userId) {
      throw new AppError(403, 'not_owner', 'Это может только владелец комнаты');
    }
    const effects: RoomEffect[] = [];
    change(room.state, now, effects);
    const after = await refresh(db, room, game, now, true, effects);
    const cashedOut = [...before, ...after].find(
      (e): e is Extract<RoomEffect, { type: 'cashout' }> => e.type === 'cashout' && e.userId === userId,
    );
    return { body: await respond(db, room, userId, game, now), cashedOut };
  });
}

/**
 * Продвигает игру, выполняет эффекты и сохраняет стол, если он изменился.
 * force — сохранить в любом случае (стол изменили до вызова). Возвращает выполненные эффекты.
 */
async function refresh(
  db: Queryable,
  room: RoomRow,
  game: GameRow,
  now: number,
  force: boolean,
  effects: RoomEffect[] = [],
): Promise<RoomEffect[]> {
  let changed = force;
  if (room.status === 'open' && !room.state.closed) {
    changed = advanceRoom(room.state, now, { allowNewHands: game.is_active }, effects) || changed;
  }
  for (const effect of effects) await applyEffect(db, room.id, effect);
  if (changed || effects.length) await saveRoom(db, room);
  return effects;
}

async function saveRoom(db: Queryable, room: RoomRow) {
  const tick = nextTickAt(room.state);
  const closed = room.state.closed;
  const { rows } = await db.query<{ version: number; status: RoomRow['status'] }>(
    `UPDATE poker_rooms
        SET state = $2::jsonb, version = version + 1, owner_id = $3,
            next_tick_at = CASE WHEN $4::double precision IS NULL THEN NULL ELSE to_timestamp($4 / 1000.0) END,
            status = CASE WHEN $5 THEN 'closed' ELSE status END,
            closed_at = CASE WHEN $5 AND closed_at IS NULL THEN now() ELSE closed_at END,
            updated_at = now()
      WHERE id = $1
      RETURNING version, status`,
    [room.id, JSON.stringify(room.state), room.state.ownerId, tick, closed],
  );
  room.version = rows[0]!.version;
  room.status = rows[0]!.status;
}

/** Деньги и история: эффекты из domain/poker/room.ts выполняются в той же транзакции. */
async function applyEffect(db: Queryable, roomId: number, effect: RoomEffect) {
  if (effect.type === 'hand') {
    const rec = effect.record;
    await db.query(
      `INSERT INTO poker_hands (session_id, user_id, hand_no, hole_cards, board, pot, invested, won, result_data)
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7, $8, $9::jsonb)
       ON CONFLICT (session_id, hand_no) DO NOTHING`,
      [
        effect.sessionId,
        effect.userId,
        rec.handNo,
        JSON.stringify(rec.holeCards),
        JSON.stringify(rec.board),
        rec.pot,
        rec.invested,
        rec.won,
        JSON.stringify({ ...rec.resultData, roomId }),
      ],
    );
    return;
  }
  // Расчёт ушедшего или проигравшего: стол → баланс, ставка закрыта, посадка закрыта.
  if (effect.amount > 0) await moveBetCoins(db, effect.userId, effect.betId, 'win', effect.amount);
  const betResult = {
    reason: effect.reason,
    roomId,
    finalStack: effect.amount,
    profit: effect.amount - effect.buyIn,
    ...effect.stats,
  };
  await db.query(
    `UPDATE bets SET payout = $2, status = $3, settled_at = now(), result_data = $4::jsonb
      WHERE id = $1 AND status = 'pending'`,
    [effect.betId, effect.amount, effect.amount > 0 ? 'won' : 'lost', JSON.stringify(betResult)],
  );
  await db.query(
    `UPDATE poker_sessions SET status = 'closed', updated_at = now(), closed_at = now()
      WHERE id = $1 AND status = 'active'`,
    [effect.sessionId],
  );
}

/** Бай-ин: ставка, списание с баланса и посадка (poker_sessions с room_id). */
async function takeBuyIn(db: Queryable, userId: number, roomId: number, game: GameRow, buyIn: number, requestId: string) {
  const bet = await db.query<{ id: number }>(
    `INSERT INTO bets (user_id, game_id, request_id, amount, bet_data)
     VALUES ($1, $2, $3, $4, $5::jsonb) RETURNING id`,
    [
      userId,
      game.id,
      requestId,
      buyIn,
      JSON.stringify({ kind: 'poker_room', roomId, buyIn, smallBlind: POKER_RULES.smallBlind, bigBlind: POKER_RULES.bigBlind }),
    ],
  );
  const betId = bet.rows[0]!.id;
  await moveBetCoins(db, userId, betId, 'bet', -buyIn);
  const session = await db
    .query<{ id: number }>(
      `INSERT INTO poker_sessions (user_id, bet_id, state, room_id) VALUES ($1, $2, $3::jsonb, $4) RETURNING id`,
      [userId, betId, JSON.stringify({ version: 1, kind: 'room', roomId }), roomId],
    )
    .catch(alreadySeatedError);
  return { betId, sessionId: session.rows[0]!.id };
}

/**
 * Повтор запроса с тем же requestId: бай-ин уже взят — возвращаем комнату, куда он ушёл.
 * Тот же requestId для другой суммы или игры — 409.
 */
async function findRequest(db: Queryable, userId: number, requestId: string, game: GameRow, buyIn: number) {
  const { rows } = await db.query<{ game_id: number; amount: number; room_id: string | null }>(
    `SELECT game_id, amount, bet_data->>'roomId' AS room_id FROM bets WHERE user_id = $1 AND request_id = $2`,
    [userId, requestId],
  );
  const prev = rows[0];
  if (!prev) return null;
  if (prev.game_id !== game.id || prev.amount !== buyIn || prev.room_id === null) {
    throw new AppError(409, 'request_id_reused', 'Этот requestId уже использован для другой операции');
  }
  return { id: Number(prev.room_id) };
}

/** Ответ на повтор создания: читаем комнату без блокировки — строка игрока уже заблокирована. */
async function respondFor(db: Queryable, previous: { id: number }, userId: number): Promise<RoomResponse> {
  const { rows } = await db.query<RoomRow>(`SELECT id, name, status, version, state FROM poker_rooms WHERE id = $1`, [
    previous.id,
  ]);
  if (!rows[0]) throw roomNotFound();
  return respond(db, rows[0], userId, await getGame(db), Date.now());
}

async function respond(db: Queryable, room: RoomRow, userId: number, game: GameRow, now: number): Promise<RoomResponse> {
  const { balance } = await getPlayer(db, userId, false);
  return {
    balance,
    serverNow: now,
    room: {
      id: room.id,
      name: room.name,
      version: room.version,
      ownerId: room.state.ownerId,
      isOwner: room.state.ownerId === userId,
      closed: room.status === 'closed',
      rules: rulesOf(game),
      ...roomTableView(room.state, userId),
    },
  };
}
