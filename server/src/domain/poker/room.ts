// Покерная комната — общий стол для нескольких живых игроков и ботов.
//
// Здесь нет базы данных и часов: состояние комнаты — JSON (poker_rooms.state),
// текущее время передаётся параметром now (мс). Деньги и история раздач здесь не
// меняются: функции складывают «эффекты» (RoomEffect), а application/poker/rooms-service.ts выполняет
// их в той же транзакции БД, где сохраняется комната.
//
// Как идёт игра:
//   • места (slots) — пустые, боты и живые игроки; индекс места = индекс в table.seats;
//   • раздача начинается сама, когда за столом хотя бы двое с фишками и среди них есть человек;
//   • боты ходят с небольшой паузой, живому игроку даётся ROOM_RULES.turnMs на ход —
//     по истечении сервер делает чек или фолд; после нескольких таких пропусков игрок
//     «отходит» и не получает карты, пока не вернётся;
//   • после раздачи — пауза, итоги пишутся в историю, ушедшие и проигравшие освобождают места.

import { AppError } from '../../core/errors.ts';
import { BOT_PROFILES, decideBotAction } from './bot.ts';
import {
  applyAction,
  buildView,
  createTable,
  forceFold,
  getLegalActions,
  isParticipant,
  newSeat,
  PokerRuleError,
  seatAt,
  startHand,
  STYLE_LABELS,
  type BotStyle,
  type SeatInit,
  type TableState,
} from './engine.ts';
import { buildHandRecord, countHand, POKER_RULES, type HandRecord } from './solo-session.ts';
import type { PlayerAction, PublicView, SessionStats } from './types.ts';

export const ROOM_RULES = {
  minSeats: 2,
  maxSeats: 8,
  nameMaxLength: 40,
  /** Время на ход живого игрока. */
  turnMs: 30_000,
  /** Сколько «думает» бот перед ходом. */
  botDelayMs: [900, 1700] as const,
  /** Пауза после раздачи, чтобы все увидели итог. */
  handPauseMs: 5_000,
  /** Пауза перед первой раздачей, когда за столом собрались игроки. */
  firstHandPauseMs: 2_000,
  /** После стольких пропущенных ходов подряд игрок «отходит» от стола. */
  sitOutAfterTimeouts: 2,
  /** Отошедший дольше этого времени встаёт из-за стола сам, фишки возвращаются на баланс. */
  sitOutKickMs: 10 * 60_000,
} as const;

/** Боты общих столов: первые — те же, что за столом с ботами, плюс ещё трое. */
export const ROOM_BOTS: { name: string; style: BotStyle }[] = [
  ...BOT_PROFILES,
  { name: 'Жанна', style: 'tight' },
  { name: 'Захар', style: 'aggressive' },
  { name: 'Ирина', style: 'loose' },
];

export interface PlayerSlot {
  kind: 'player';
  userId: number;
  name: string;
  /** poker_sessions.id — посадка игрока, к ней привязана история раздач. */
  sessionId: number;
  /** bets.id — бай-ин; при уходе в неё пишется payout. */
  betId: number;
  buyIn: number;
  /** Ушёл посреди раздачи: фишки вернутся на баланс, когда раздача закончится. */
  leaving: boolean;
  /** Пропущенные ходы подряд. */
  timeouts: number;
  /** Когда игрок «отошёл» (мс) или null. */
  sitOutSince: number | null;
  stats: SessionStats;
}

export interface BotSlot {
  kind: 'bot';
  /** Индекс в ROOM_BOTS. */
  profile: number;
  /** Владелец убрал бота посреди раздачи — место освободится после неё. */
  leaving: boolean;
}

export interface EmptySlot {
  kind: 'empty';
}

export type Slot = PlayerSlot | BotSlot | EmptySlot;

/** Что и когда сервер сделает сам: ход бота, автоход по таймеру или новая раздача. */
export interface Due {
  /** К какому моменту игры относится срок — меняется после каждого хода. */
  key: string;
  at: number;
}

export interface RoomState {
  version: 1;
  ownerId: number | null;
  table: TableState;
  slots: Slot[];
  /** Стек бота при посадке и докупке. */
  botStack: number;
  due: Due | null;
  lastRecordedHand: number;
  /** За столом не осталось живых игроков — комната закрыта. */
  closed: boolean;
}

export type RoomEffect =
  | { type: 'hand'; userId: number; sessionId: number; record: HandRecord }
  | {
      type: 'cashout';
      userId: number;
      sessionId: number;
      betId: number;
      buyIn: number;
      amount: number;
      reason: 'leave' | 'bust';
      stats: SessionStats;
    };

export interface NewPlayer {
  userId: number;
  name: string;
  sessionId: number;
  betId: number;
  buyIn: number;
}

// ---------------------------------------------------------------------------
// Места
// ---------------------------------------------------------------------------

const emptySeatInit = (i: number): SeatInit => ({ id: `e${i}`, name: '', isBot: false, stack: 0 });

function botSeatInit(profile: number, stack: number): SeatInit {
  const bot = ROOM_BOTS[profile]!;
  return { id: `b${profile}`, name: bot.name, isBot: true, style: bot.style, stack };
}

const playerSeatInit = (p: NewPlayer): SeatInit => ({ id: `u${p.userId}`, name: p.name, isBot: false, named: true, stack: p.buyIn });

function playerSlot(p: NewPlayer): PlayerSlot {
  return {
    kind: 'player',
    ...p,
    leaving: false,
    timeouts: 0,
    sitOutSince: null,
    stats: { handsPlayed: 0, handsWon: 0, biggestPot: 0 },
  };
}

function setSlot(state: RoomState, i: number, slot: Slot, seat: SeatInit) {
  state.slots[i] = slot;
  state.table.seats[i] = newSeat(seat);
}

const freeSlot = (state: RoomState, i: number) => setSlot(state, i, { kind: 'empty' }, emptySeatInit(i));

/** Первый бот, которого ещё нет за столом. */
function nextBotProfile(state: RoomState): number {
  const used = new Set(state.slots.flatMap((s) => (s.kind === 'bot' ? [s.profile] : [])));
  const free = ROOM_BOTS.findIndex((_, i) => !used.has(i));
  if (free < 0) throw new AppError(409, 'no_bots_left', 'Все боты уже за столом');
  return free;
}

export function playerIndex(state: RoomState, userId: number): number {
  return state.slots.findIndex((s) => s.kind === 'player' && s.userId === userId);
}

function requirePlayer(state: RoomState, userId: number): { index: number; slot: PlayerSlot } {
  const index = playerIndex(state, userId);
  const slot = state.slots[index];
  if (!slot || slot.kind !== 'player') throw new AppError(404, 'not_seated', 'Вы не сидите за этим столом');
  return { index, slot };
}

/** Свободное место: указанное или первое попавшееся. */
function emptyIndex(state: RoomState, seat: number | undefined): number {
  if (seat === undefined) {
    const index = state.slots.findIndex((s) => s.kind === 'empty');
    if (index < 0) throw new AppError(409, 'room_full', 'Свободных мест нет');
    return index;
  }
  if (!state.slots[seat]) throw new AppError(404, 'seat_not_found', 'Такого места за столом нет');
  if (state.slots[seat]!.kind !== 'empty') throw new AppError(409, 'seat_taken', 'Это место уже занято');
  return seat;
}

const handInProgress = (state: RoomState) => state.table.stage !== 'finished';

// ---------------------------------------------------------------------------
// Создание комнаты и действия за столом
// ---------------------------------------------------------------------------

export function createRoomState(owner: NewPlayer, seats: number, bots: number): RoomState {
  if (seats < ROOM_RULES.minSeats || seats > ROOM_RULES.maxSeats) {
    throw new AppError(400, 'invalid_seats', `Мест за столом — от ${ROOM_RULES.minSeats} до ${ROOM_RULES.maxSeats}`, {
      field: 'seats',
    });
  }
  if (bots < 0 || bots > seats - 1) {
    throw new AppError(400, 'invalid_bots', `Ботов — от 0 до ${seats - 1}: одно место ваше`, { field: 'bots' });
  }
  const inits: SeatInit[] = [playerSeatInit(owner)];
  const slots: Slot[] = [playerSlot(owner)];
  for (let i = 1; i < seats; i++) {
    if (i <= bots) {
      inits.push(botSeatInit(i - 1, owner.buyIn));
      slots.push({ kind: 'bot', profile: i - 1, leaving: false });
    } else {
      inits.push(emptySeatInit(i));
      slots.push({ kind: 'empty' });
    }
  }
  return {
    version: 1,
    ownerId: owner.userId,
    table: createTable({ smallBlind: POKER_RULES.smallBlind, bigBlind: POKER_RULES.bigBlind, seats: inits }),
    slots,
    botStack: owner.buyIn,
    due: null,
    lastRecordedHand: 0,
    closed: false,
  };
}

/** Посадить игрока на свободное место. В идущей раздаче он не участвует — карты получит в следующей. */
export function seatPlayer(state: RoomState, player: NewPlayer, seat?: number): number {
  if (state.closed) throw new AppError(409, 'room_closed', 'Комната уже закрыта');
  if (playerIndex(state, player.userId) >= 0) throw new AppError(409, 'already_seated', 'Вы уже сидите за этим столом');
  const index = emptyIndex(state, seat);
  setSlot(state, index, playerSlot(player), playerSeatInit(player));
  return index;
}

/** Владелец добавляет пустое место (до ROOM_RULES.maxSeats). */
export function addSeat(state: RoomState): number {
  if (state.slots.length >= ROOM_RULES.maxSeats) {
    throw new AppError(409, 'max_seats', `За столом не больше ${ROOM_RULES.maxSeats} мест`);
  }
  const index = state.slots.length;
  state.slots.push({ kind: 'empty' });
  state.table.seats.push(newSeat(emptySeatInit(index)));
  return index;
}

/** Владелец сажает бота на свободное место (указанное или первое). */
export function addBot(state: RoomState, seat?: number): number {
  const index = emptyIndex(state, seat);
  const profile = nextBotProfile(state);
  setSlot(state, index, { kind: 'bot', profile, leaving: false }, botSeatInit(profile, state.botStack));
  return index;
}

/** Владелец убирает бота. Если бот в раздаче — он сбрасывает карты и уходит после неё. */
export function removeBot(state: RoomState, seat: number): void {
  const slot = state.slots[seat];
  if (!slot || slot.kind !== 'bot') throw new AppError(404, 'bot_not_found', 'На этом месте нет бота');
  if (handInProgress(state) && seatAt(state.table, seat).inHand) {
    forceFold(state.table, seat);
    slot.leaving = true;
  } else {
    freeSlot(state, seat);
  }
}

/** Ход живого игрока. */
export function playerAct(state: RoomState, userId: number, action: PlayerAction): void {
  const { index, slot } = requirePlayer(state, userId);
  if (!handInProgress(state) || state.table.toAct !== index) {
    throw new AppError(409, 'not_your_turn', 'Сейчас не ваш ход');
  }
  try {
    applyAction(state.table, index, action);
  } catch (error) {
    if (error instanceof PokerRuleError) throw new AppError(400, 'invalid_move', error.message);
    throw error;
  }
  slot.timeouts = 0;
}

/**
 * Игрок встаёт из-за стола. Вне раздачи фишки возвращаются сразу (эффект cashout),
 * посреди раздачи — карты сбрасываются, а фишки вернутся после неё.
 * Возвращает true, если возврат отложен до конца раздачи.
 */
export function leaveRoom(state: RoomState, userId: number, effects: RoomEffect[]): boolean {
  const { index, slot } = requirePlayer(state, userId);
  if (handInProgress(state) && seatAt(state.table, index).inHand) {
    forceFold(state.table, index);
    slot.leaving = true;
    // Фолд мог закончить раздачу — тогда расчёт сделает advance.
    return true;
  }
  cashOut(state, index, 'leave', effects);
  return false;
}

/** «Отойти» (away = true) или вернуться за стол. */
export function setAway(state: RoomState, userId: number, away: boolean, now: number): void {
  const { index, slot } = requirePlayer(state, userId);
  const seat = seatAt(state.table, index);
  seat.sittingOut = away;
  slot.timeouts = 0;
  slot.sitOutSince = away ? now : null;
}

function cashOut(state: RoomState, index: number, reason: 'leave' | 'bust', effects: RoomEffect[]) {
  const slot = state.slots[index];
  if (!slot || slot.kind !== 'player') return;
  const amount = seatAt(state.table, index).stack;
  effects.push({
    type: 'cashout',
    userId: slot.userId,
    sessionId: slot.sessionId,
    betId: slot.betId,
    buyIn: slot.buyIn,
    amount,
    reason,
    stats: slot.stats,
  });
  freeSlot(state, index);
  if (state.ownerId === slot.userId) {
    // Права владельца переходят к следующему игроку за столом.
    const heir = state.slots.find((s): s is PlayerSlot => s.kind === 'player');
    state.ownerId = heir ? heir.userId : null;
  }
}

// ---------------------------------------------------------------------------
// Ход времени: боты, таймер хода, конец раздачи, новая раздача
// ---------------------------------------------------------------------------

/** Ключ текущего момента игры: каждый ход дописывает строку в лог, поэтому ключ меняется. */
const dueKey = (t: TableState) => (t.stage === 'finished' ? `deal:${t.handNo}` : `act:${t.handNo}:${t.log.length}`);

/** Можно ли начать раздачу: хотя бы двое с фишками, и среди них живой игрок. */
export function canDeal(state: RoomState): boolean {
  let players = 0;
  let humans = 0;
  state.slots.forEach((slot, i) => {
    const seat = seatAt(state.table, i);
    if (slot.kind === 'player' && !slot.leaving && isParticipant(seat)) {
      players += 1;
      humans += 1;
    }
    // Бот без фишек докупится перед раздачей.
    if (slot.kind === 'bot' && !slot.leaving) players += 1;
  });
  return players >= 2 && humans >= 1;
}

/** Закончившуюся раздачу — в историю каждого живого игрока, который в ней участвовал. */
function recordHand(state: RoomState, effects: RoomEffect[]): boolean {
  const t = state.table;
  if (t.stage !== 'finished' || !t.result || t.handNo <= state.lastRecordedHand) return false;
  state.lastRecordedHand = t.handNo;
  state.slots.forEach((slot, i) => {
    if (slot.kind !== 'player' || !seatAt(t, i).inHand) return;
    const record = buildHandRecord(t, i);
    countHand(slot.stats, record);
    effects.push({ type: 'hand', userId: slot.userId, sessionId: slot.sessionId, record });
  });
  return true;
}

/** Между раздачами: ушедшие и проигравшие освобождают места, долго отсутствующие встают. */
function settle(state: RoomState, now: number, effects: RoomEffect[]): boolean {
  let changed = false;
  state.slots.forEach((slot, i) => {
    const seat = seatAt(state.table, i);
    if (slot.kind === 'bot' && slot.leaving) {
      freeSlot(state, i);
      changed = true;
    }
    if (slot.kind !== 'player') return;
    if (slot.leaving) {
      cashOut(state, i, 'leave', effects);
    } else if (seat.stack === 0) {
      cashOut(state, i, 'bust', effects);
    } else if (slot.sitOutSince !== null && now - slot.sitOutSince >= ROOM_RULES.sitOutKickMs) {
      cashOut(state, i, 'leave', effects);
    } else {
      return;
    }
    changed = true;
  });
  return changed;
}

const botDelay = (rand: () => number) => {
  const [min, max] = ROOM_RULES.botDelayMs;
  return min + Math.floor(rand() * (max - min));
};

export interface AdvanceOptions {
  /** false — покер выключен администратором: текущую раздачу доигрывают, новых не начинают. */
  allowNewHands: boolean;
  rand?: () => number;
}

/**
 * Продвигает комнату к моменту now: ходы ботов, автоход по таймеру, итоги раздачи,
 * новая раздача. Возвращает true, если состояние изменилось (его нужно сохранить).
 */
export function advanceRoom(state: RoomState, now: number, opts: AdvanceOptions, effects: RoomEffect[]): boolean {
  const rand = opts.rand ?? Math.random;
  let changed = false;

  /** Наступил ли срок для текущего момента игры; при новом моменте — назначает срок через ms. */
  const isDue = (ms: number) => {
    const key = dueKey(state.table);
    if (state.due?.key !== key) {
      state.due = { key, at: now + ms };
      changed = true;
    }
    return now >= state.due.at;
  };

  for (let guard = 0; guard < 500; guard++) {
    if (state.closed) break;
    const t = state.table;

    if (t.stage !== 'finished') {
      const index = t.toAct;
      const slot = state.slots[index];
      if (!slot || slot.kind === 'empty') throw new Error(`Ход у пустого места ${index}`);
      if (slot.kind === 'bot') {
        if (!isDue(botDelay(rand))) break;
        applyAction(t, index, decideBotAction(t, index, rand));
        changed = true;
        continue;
      }
      if (!isDue(ROOM_RULES.turnMs)) break;
      // Время на ход вышло: чек, если можно, иначе фолд.
      const legal = getLegalActions(t, index);
      applyAction(t, index, { type: legal?.canCheck ? 'check' : 'fold' });
      slot.timeouts += 1;
      if (slot.timeouts >= ROOM_RULES.sitOutAfterTimeouts && !slot.leaving) {
        seatAt(t, index).sittingOut = true;
        slot.sitOutSince = now;
        t.log.push(`${slot.name} не отвечает и пропускает раздачи`);
      }
      changed = true;
      continue;
    }

    // Раздача закончена (или ещё не начиналась).
    if (recordHand(state, effects)) {
      state.due = { key: dueKey(t), at: now + ROOM_RULES.handPauseMs };
      changed = true;
    }
    if (settle(state, now, effects)) changed = true;

    if (!state.slots.some((s) => s.kind === 'player')) {
      state.closed = true;
      state.due = null;
      changed = true;
      break;
    }
    if (!opts.allowNewHands || !canDeal(state)) {
      if (state.due) {
        state.due = null;
        changed = true;
      }
      break;
    }
    if (!isDue(ROOM_RULES.firstHandPauseMs)) break;
    startHand(t, { rebuyBotsTo: state.botStack });
    changed = true;
  }
  return changed;
}

/** Когда серверным часам снова заглянуть в комнату (poker_rooms.next_tick_at), мс или null. */
export function nextTickAt(state: RoomState): number | null {
  if (state.closed) return null;
  if (state.due) return state.due.at;
  // Отошедших игроков нужно со временем поднять из-за стола, даже если раздач нет.
  const away = state.slots.flatMap((s) => (s.kind === 'player' && s.sitOutSince !== null ? [s.sitOutSince] : []));
  return away.length ? Math.min(...away) + ROOM_RULES.sitOutKickMs : null;
}

// ---------------------------------------------------------------------------
// Что видят игроки
// ---------------------------------------------------------------------------

export type RoomSeatView =
  | { index: number; kind: 'empty' }
  | { index: number; kind: 'bot'; name: string; style: string; leaving: boolean }
  | { index: number; kind: 'player'; name: string; isYou: boolean; isOwner: boolean; leaving: boolean; away: boolean };

export interface RoomTableView {
  /** Стол глазами зрителя или игрока: чужие карты скрыты до вскрытия. */
  view: PublicView;
  seats: RoomSeatView[];
  you: {
    seat: number;
    buyIn: number;
    stats: SessionStats;
    leaving: boolean;
    away: boolean;
  } | null;
  /** Чей ход и до какого момента (мс, часы сервера). У ботов срока нет. */
  turn: { seat: number; deadline: number | null } | null;
  /** Когда начнётся следующая раздача (мс) или null. */
  nextHandAt: number | null;
  /** Раздача не идёт и не начнётся: не хватает игроков. */
  waiting: boolean;
}

export function roomTableView(state: RoomState, viewerId: number | null): RoomTableView {
  const t = state.table;
  const youIndex = viewerId === null ? -1 : playerIndex(state, viewerId);
  const view = buildView(t, youIndex);
  const finished = t.stage === 'finished';
  const dueNow = state.due && state.due.key === dueKey(t) ? state.due.at : null;
  const actor = finished ? undefined : state.slots[t.toAct];

  const seats = state.slots.map((slot, i): RoomSeatView => {
    const seat = seatAt(t, i);
    if (slot.kind === 'empty') return { index: i, kind: 'empty' };
    if (slot.kind === 'bot') {
      return { index: i, kind: 'bot', name: seat.name, style: STYLE_LABELS[ROOM_BOTS[slot.profile]!.style], leaving: slot.leaving };
    }
    return {
      index: i,
      kind: 'player',
      name: slot.name,
      isYou: i === youIndex,
      isOwner: slot.userId === state.ownerId,
      leaving: slot.leaving,
      away: Boolean(seat.sittingOut),
    };
  });

  const youSlot = state.slots[youIndex];
  return {
    view,
    seats,
    you:
      youSlot?.kind === 'player'
        ? {
            seat: youIndex,
            buyIn: youSlot.buyIn,
            stats: youSlot.stats,
            leaving: youSlot.leaving,
            away: Boolean(seatAt(t, youIndex).sittingOut),
          }
        : null,
    turn: finished ? null : { seat: t.toAct, deadline: actor?.kind === 'player' ? dueNow : null },
    nextHandAt: finished ? dueNow : null,
    waiting: finished && !canDeal(state),
  };
}

/** Короткая сводка для списка комнат. */
export function roomSummary(state: Pick<RoomState, 'slots'> & { table: Pick<TableState, 'handNo' | 'stage'> }) {
  const count = (kind: Slot['kind']) => state.slots.filter((s) => s.kind === kind).length;
  return {
    seats: state.slots.length,
    players: count('player'),
    bots: count('bot'),
    free: count('empty'),
    handNo: state.table.handNo,
    playing: state.table.stage !== 'finished',
    names: state.slots.flatMap((s) => (s.kind === 'player' ? [s.name] : [])),
  };
}
