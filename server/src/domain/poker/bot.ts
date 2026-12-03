// Компьютерные соперники.
//
// Бот оценивает «эквити» — шанс выиграть банк — методом Монте-Карло:
// много раз случайно раздаёт соперникам карты и докладывает борд, считая,
// как часто его рука лучше. Свои карты и борд он знает, чужие и будущие — НЕТ
// (бот не подглядывает ни в state.seats[i].hole соперников, ни в колоду state.deck).
//
// Чтобы игра была живой, а не «бот всегда знает, когда он впереди», решения не жёсткие:
//   • бот оценивает свою руку с ошибкой (как человек, который неточно считает шансы);
//   • решения вероятностные: на границе «колл/фолд» бот иногда ошибается в обе стороны;
//   • большую ставку соперника он уважает — она обычно означает сильную руку;
//   • с дро (флеш, стрит) он полублефует и доезжает, сильную руку иногда разыгрывает медленно;
//   • размер ставок разный, а не всегда одна и та же доля банка.
// Дальше всё подстраивается под характер бота.

import type { Card, PlayerAction } from './types.ts';
import { cardCode, newDeck, rankValue } from './cards.ts';
import { scoreCodes } from './evaluator.ts';
import { applyAction, getLegalActions, seatAt, totalPot, type BotStyle, type TableState } from './engine.ts';

interface StyleParams {
  /** Сдвиг порога рук до флопа (по шкале Чена): + играет больше рук. */
  preflopShift: number;
  /** Насколько охотнее уравнивает ставки после флопа (добавка к эквити). */
  looseness: number;
  /** Насколько охотнее ставит и повышает сам. */
  aggression: number;
  /** Вероятность блефа. */
  bluff: number;
  /** Насколько бот ошибается в оценке своих шансов (стандартное отклонение эквити). */
  misread: number;
  /** Вероятность медленно разыграть очень сильную руку (чек или колл вместо ставки). */
  trap: number;
  /** Насколько бот верит большим ставкам соперников (0 — не верит, 1 — сильно). */
  respect: number;
}

const STYLE_PARAMS: Record<BotStyle, StyleParams> = {
  tight: { preflopShift: -1, looseness: -0.04, aggression: 0.08, bluff: 0.03, misread: 0.05, trap: 0.15, respect: 1 },
  balanced: { preflopShift: 0, looseness: 0, aggression: 0.22, bluff: 0.07, misread: 0.07, trap: 0.2, respect: 0.75 },
  aggressive: { preflopShift: 1, looseness: 0.02, aggression: 0.4, bluff: 0.11, misread: 0.07, trap: 0.1, respect: 0.55 },
  loose: { preflopShift: 2, looseness: 0.08, aggression: 0.12, bluff: 0.06, misread: 0.11, trap: 0.1, respect: 0.3 },
};

/**
 * Формула Чена — простая оценка стартовой руки: от -1 (7-2 разномастные)
 * до 20 (пара тузов). Около 10 и выше — сильные руки.
 */
export function chenScore(hole: Card[]): number {
  const [hi = 0, lo = 0] = hole.map(rankValue).sort((a, b) => b - a);
  const points = (v: number) => (v === 14 ? 10 : v === 13 ? 8 : v === 12 ? 7 : v === 11 ? 6 : v / 2);
  let score = points(hi);
  if (hi === lo) return Math.max(5, Math.ceil(score * 2));
  if (hole[0]?.[1] === hole[1]?.[1]) score += 2;
  const gap = hi - lo - 1;
  score -= [0, 1, 2, 4][gap] ?? 5;
  if (gap <= 1 && hi < 12) score += 1;
  return Math.ceil(score);
}

export const BOT_PROFILES: { name: string; style: BotStyle }[] = [
  { name: 'Аркадий', style: 'tight' },
  { name: 'Варвара', style: 'aggressive' },
  { name: 'Глеб', style: 'balanced' },
  { name: 'Дуся', style: 'loose' },
  { name: 'Евгений', style: 'balanced' },
];

/** Вероятность выиграть (ничья считается долей) против opponents случайных рук. */
export function estimateEquity(
  hole: Card[],
  board: Card[],
  opponents: number,
  iterations: number,
  rand: () => number = Math.random,
): number {
  const known = new Set<Card>([...hole, ...board]);
  const rest = newDeck()
    .filter((c) => !known.has(c))
    .map(cardCode);
  const holeCodes = hole.map(cardCode);
  const boardCodes = board.map(cardCode);
  const needBoard = 5 - board.length;
  const need = needBoard + opponents * 2;

  let total = 0;
  for (let it = 0; it < iterations; it++) {
    // Частичное тасование: нужны только первые need карт.
    for (let i = 0; i < need; i++) {
      const j = i + Math.floor(rand() * (rest.length - i));
      const t = rest[i]!;
      rest[i] = rest[j]!;
      rest[j] = t;
    }
    const fullBoard = boardCodes.concat(rest.slice(0, needBoard));
    const mine = scoreCodes(holeCodes.concat(fullBoard));
    let ties = 0;
    let lost = false;
    for (let o = 0; o < opponents; o++) {
      const k = needBoard + o * 2;
      const theirs = scoreCodes([rest[k]!, rest[k + 1]!, ...fullBoard]);
      if (theirs > mine) {
        lost = true;
        break;
      }
      if (theirs === mine) ties++;
    }
    if (!lost) total += 1 / (ties + 1);
  }
  return total / iterations;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Нормальное распределение (Бокс — Мюллер) из равномерного генератора. */
function gauss(rand: () => number): number {
  const u = Math.max(rand(), 1e-9);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

/** «Мягкий» порог: при большом запасе почти всегда «да», около нуля — как монетка. */
const leaning = (margin: number, softness: number) => 1 / (1 + Math.exp(-margin / softness));

/**
 * Дро на флопе и тёрне: четыре карты к флешу или стриту, хотя бы одна — своя.
 * strong — флеш-дро или двусторонний стрит-дро (8–9 аутов), weak — гатшот (4 аута).
 */
export function drawInfo(hole: Card[], board: Card[]): { strong: boolean; weak: boolean } {
  if (board.length < 3 || board.length >= 5) return { strong: false, weak: false };
  const cards = [...hole, ...board];
  const bySuit = new Map<string, Card[]>();
  for (const c of cards) bySuit.set(c[1]!, [...(bySuit.get(c[1]!) ?? []), c]);
  const flush = [...bySuit.values()].some((cs) => cs.length === 4 && cs.some((c) => hole.includes(c)));

  const ranks = new Set(cards.map(rankValue));
  if (ranks.has(14)) ranks.add(1); // туз внизу: A-2-3-4-5
  const holeRanks = new Set(hole.map(rankValue).flatMap((v) => (v === 14 ? [14, 1] : [v])));
  let open = false;
  let gutshot = false;
  for (let low = 1; low <= 10; low++) {
    const window = [0, 1, 2, 3, 4].map((k) => low + k);
    const present = window.filter((v) => ranks.has(v));
    if (present.length === 5) return { strong: flush, weak: false }; // стрит уже собран
    if (present.length !== 4 || !present.some((v) => holeRanks.has(v))) continue;
    const missing = window.find((v) => !ranks.has(v))!;
    // Не хватает крайней карты и стрит можно продолжить с другой стороны — двусторонний дро.
    if ((missing === low && low + 5 <= 14) || (missing === low + 4 && low > 1)) open = true;
    else gutshot = true;
  }
  return { strong: flush || open, weak: !flush && !open && gutshot };
}

export function decideBotAction(state: TableState, idx: number, rand: () => number = Math.random): PlayerAction {
  const seat = seatAt(state, idx);
  const legal = getLegalActions(state, idx);
  if (!legal) throw new Error('Бот пытается ходить не в свою очередь');

  const p = STYLE_PARAMS[seat.style ?? 'balanced'];
  const pot = totalPot(state);
  const toCall = legal.callAmount;
  const chance = (probability: number) => rand() < clamp(probability, 0, 1);

  /** Рейз «до» суммы в пределах правил; если это весь стек — олл-ин. */
  const raiseTo = (target: number): PlayerAction => {
    if (!legal.canRaise) return toCall > 0 ? { type: 'call' } : { type: 'check' };
    const to = clamp(Math.round(target), legal.minRaiseTo, legal.maxRaiseTo);
    return to >= legal.maxRaiseTo ? { type: 'allin' } : { type: 'raise', amount: to };
  };
  const passive = (): PlayerAction => (toCall === 0 ? { type: 'check' } : { type: 'fold' });
  /** Доля банка для ставки: чем сильнее рука, тем крупнее в среднем, но с разбросом. */
  const sizing = (strength: number) => {
    const sizes = [0.33, 0.5, 0.66, 0.75, 1];
    return sizes[clamp(Math.floor((clamp(strength, 0, 1) * 0.6 + rand() * 0.6) * sizes.length), 0, sizes.length - 1)]!;
  };

  // ---- До флопа: оценка стартовой руки по формуле Чена + «настроение» бота ----
  if (state.stage === 'preflop') {
    const chen = chenScore(seat.hole) + p.preflopShift + (rand() * 3 - 1.5);
    const bb = state.bigBlind;
    const unraised = state.currentBet <= bb;
    if (unraised) {
      if (chen >= 10) {
        // Иногда сильную руку просто уравнивают, чтобы не спугнуть.
        if (toCall > 0 && chance(p.trap)) return { type: 'call' };
        return raiseTo(pot + (2 + rand() * 1.5) * bb);
      }
      if (chen >= 8 && chance(p.aggression)) return raiseTo(pot + (2 + rand()) * bb);
      if (toCall === 0) return chance(p.bluff) ? raiseTo(pot + 2 * bb) : { type: 'check' };
      // Малый блайнд доставляет половину блайнда с рукой послабее.
      if (chen >= 6.5 || (toCall < bb && chen >= 4.5)) return { type: 'call' };
      if (chance(Math.max(0, p.looseness) * 2)) return { type: 'call' };
      return { type: 'fold' };
    }
    // Против рейза.
    const bigPart = toCall >= (seat.stack + seat.bet) * 0.4;
    if (chen >= 13 || (chen >= 11 && chance(p.aggression))) return raiseTo(state.currentBet * (2.5 + rand()));
    if (bigPart) return chen >= 11 || (chen >= 9.5 && chance(0.1 + p.looseness * 3)) ? { type: 'call' } : passive();
    if (chen >= 8.5 || (chen >= 6.5 && toCall <= 4 * bb)) return { type: 'call' };
    if (toCall <= 4 * bb && chance(p.bluff / 2)) return raiseTo(state.currentBet * 3);
    // «Посмотрю флоп» — недорогой колл со слабой рукой.
    if (toCall <= 3 * bb && chance(0.06 + Math.max(0, p.looseness))) return { type: 'call' };
    return passive();
  }

  // ---- После флопа: эквити методом Монте-Карло, но с ошибкой оценки ----
  const opponents = Math.max(1, state.seats.filter((s, i) => i !== idx && s.inHand && !s.folded).length);
  const equity = estimateEquity(seat.hole, state.board, opponents, 250, rand);
  const fair = 1 / (opponents + 1);
  const streetsLeft = 5 - state.board.length;
  const draw = drawInfo(seat.hole, state.board);
  // Бот видит свои шансы неточно; крупная ставка соперника заставляет думать, что тот сильнее.
  let read = equity + gauss(rand) * p.misread;
  if (toCall > 0) read -= clamp(toCall / Math.max(1, pot), 0, 1.5) * 0.08 * p.respect;
  const edge = (read - fair) / (1 - fair);

  if (toCall === 0) {
    // Монстр иногда разыгрывается медленно: чек в надежде, что поставит соперник.
    if (edge > 0.55 && streetsLeft > 0 && chance(p.trap)) return { type: 'check' };
    if (chance(leaning(edge - (0.3 - p.aggression * 0.3), 0.1))) return raiseTo(pot * sizing(edge));
    // Полублеф с хорошим дро: можно выиграть сразу, а можно доехать.
    if (draw.strong && streetsLeft > 0 && chance(0.15 + p.aggression * 0.5)) return raiseTo(pot * (0.5 + rand() * 0.25));
    // Блеф: охотнее один на один и на поздних улицах.
    const bluffRate = p.bluff * (opponents === 1 ? 1.6 : 1) * (streetsLeft === 0 ? 1.3 : 1);
    if (chance(bluffRate)) return raiseTo(pot * (0.4 + rand() * 0.35));
    return { type: 'check' };
  }

  // Против ставки: сначала — не повысить ли.
  if (edge > 0.6 - p.aggression * 0.3 && chance(0.3 + p.aggression)) {
    return raiseTo(state.currentBet + (pot + toCall) * (0.6 + rand() * 0.5));
  }
  if (draw.strong && streetsLeft > 0 && toCall < pot * 0.6 && chance(p.aggression * 0.35)) {
    return raiseTo(state.currentBet + (pot + toCall) * 0.7);
  }
  // Шансы банка: колл выгоден, если вероятность выигрыша больше доли, которую мы докладываем.
  // Решение мягкое: рядом с границей бот бывает и слишком упрям, и слишком осторожен.
  const potOdds = toCall / (pot + toCall);
  const drawBonus = streetsLeft > 0 ? (draw.strong ? 0.06 : draw.weak ? 0.02 : 0) : 0;
  const invested = seat.totalBet / Math.max(1, seat.totalBet + seat.stack);
  const margin = read + p.looseness + drawBonus + invested * 0.12 - (potOdds * 1.1 + 0.02);
  if (chance(leaning(margin, 0.05))) return { type: 'call' };
  // Редкий блеф-рейз против небольшой ставки.
  if (toCall < pot / 3 && chance(p.bluff / 2)) return raiseTo(state.currentBet + (pot + toCall) * 0.8);
  return { type: 'fold' };
}

/**
 * Боты ходят по очереди, пока ход не дойдёт до человека или раздача не закончится.
 * onStep вызывается после каждого хода бота (сервис сохраняет кадры для анимации).
 */
export function playBotsUntilHuman(state: TableState, onStep?: () => void, rand: () => number = Math.random): void {
  let guard = 0;
  while (state.stage !== 'finished' && state.toAct >= 0 && seatAt(state, state.toAct).isBot) {
    const idx = state.toAct;
    applyAction(state, idx, decideBotAction(state, idx, rand));
    onStep?.();
    if (++guard > 1000) throw new Error('Боты не смогли закончить торговлю');
  }
}
