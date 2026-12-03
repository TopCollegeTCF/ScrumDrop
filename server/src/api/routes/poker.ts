import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../../core/errors.ts';
import { parse, requestIdSchema } from '../../core/validation.ts';
import { ROOM_RULES } from '../../domain/poker/room.ts';
import * as rooms from '../../application/poker/rooms-service.ts';
import * as poker from '../../application/poker/solo-service.ts';
import { POKER_RULES } from '../../domain/poker/solo-session.ts';
import { auth } from '../middleware/session.ts';

/**
 * Покер (техасский холдем против ботов) — /api/poker. Все методы требуют входа:
 * бай-ин списывается с баланса монет игрока, выигрыш возвращается на него же.
 * Express 5 сам передаёт ошибки из async-обработчиков в errorHandler.
 */
export const pokerRouter = Router();

const sitSchema = z.object({
  buyIn: z.number({ error: 'Укажите бай-ин' }).int('Бай-ин — целое число монет'),
  bots: z
    .number({ error: 'Укажите число соперников' })
    .int('Число соперников — целое')
    .min(1, `Соперников может быть от 1 до ${POKER_RULES.maxBots}`)
    .max(POKER_RULES.maxBots, `Соперников может быть от 1 до ${POKER_RULES.maxBots}`),
  requestId: requestIdSchema,
});

const actionSchema = z
  .object({
    type: z.enum(['fold', 'check', 'call', 'raise', 'allin'], { error: 'Неизвестное действие' }),
    amount: z.number({ error: 'Сумма рейза — число' }).int('Сумма рейза — целое число').optional(),
  })
  .refine((action) => action.type !== 'raise' || action.amount !== undefined, {
    message: 'Укажите сумму рейза',
    path: ['amount'],
  });

const historySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(12),
});

const buyInSchema = z.number({ error: 'Укажите бай-ин' }).int('Бай-ин — целое число монет');
const seatSchema = z
  .number({ error: 'Номер места — число' })
  .int('Номер места — целое число')
  .min(0, 'Такого места нет')
  .max(ROOM_RULES.maxSeats - 1, 'Такого места нет');

const createRoomSchema = z.object({
  name: z
    .string({ error: 'Название — строка' })
    .trim()
    .max(ROOM_RULES.nameMaxLength, `Название — не длиннее ${ROOM_RULES.nameMaxLength} символов`)
    .optional(),
  seats: z
    .number({ error: 'Укажите число мест' })
    .int('Число мест — целое')
    .min(ROOM_RULES.minSeats, `Мест за столом — от ${ROOM_RULES.minSeats} до ${ROOM_RULES.maxSeats}`)
    .max(ROOM_RULES.maxSeats, `Мест за столом — от ${ROOM_RULES.minSeats} до ${ROOM_RULES.maxSeats}`),
  bots: z.number({ error: 'Укажите число ботов' }).int('Число ботов — целое').min(0, 'Ботов не может быть меньше нуля'),
  buyIn: buyInSchema,
  requestId: requestIdSchema,
});

const joinSchema = z.object({ seat: seatSchema.optional(), buyIn: buyInSchema, requestId: requestIdSchema });
const awaySchema = z.object({ away: z.boolean({ error: 'away — true или false' }) });
const addBotSchema = z.object({ seat: seatSchema.optional() });
const sinceSchema = z.object({ since: z.coerce.number().int().min(0).optional() });
const idSchema = z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER);

/** Номер комнаты из адреса; мусор — как несуществующая комната. */
function roomId(raw: unknown): number {
  const parsed = idSchema.safeParse(raw);
  if (!parsed.success) throw new AppError(404, 'room_not_found', 'Комната не найдена');
  return parsed.data;
}

function seatParam(raw: unknown): number {
  const parsed = z.coerce.number().int().min(0).safeParse(raw);
  if (!parsed.success) throw new AppError(404, 'bot_not_found', 'На этом месте нет бота');
  return parsed.data;
}

const toAction = (action: z.output<typeof actionSchema>) =>
  action.type === 'raise' ? { type: 'raise' as const, amount: action.amount } : { type: action.type };

/** GET /api/poker/config — бай-ин, блайнды, соперники и баланс — для лобби. */
pokerRouter.get('/config', async (_req, res) => {
  res.json(await poker.getConfig(auth(res).userId));
});

/** GET /api/poker/state — текущий стол или session: null. */
pokerRouter.get('/state', async (_req, res) => {
  res.json(await poker.getState(auth(res).userId));
});

/** POST /api/poker/sit { buyIn, bots, requestId } — сесть за стол. */
pokerRouter.post('/sit', async (req, res) => {
  const { userId } = auth(res);
  const body = parse(sitSchema, req.body);
  const result = await poker.sit(userId, body);
  res.status(result.repeated ? 200 : 201).json(result);
});

/** POST /api/poker/action { type, amount? } — ход игрока; amount у raise — «рейз до». */
pokerRouter.post('/action', async (req, res) => {
  const { userId } = auth(res);
  const action = parse(actionSchema, req.body);
  res.json(await poker.act(userId, toAction(action)));
});

/** POST /api/poker/next-hand — следующая раздача. */
pokerRouter.post('/next-hand', async (_req, res) => {
  res.json(await poker.nextHand(auth(res).userId));
});

/** POST /api/poker/leave — встать из-за стола, фишки возвращаются на баланс. */
pokerRouter.post('/leave', async (_req, res) => {
  res.json(await poker.leave(auth(res).userId));
});

/** GET /api/poker/history?limit=12 — последние раздачи, новые сверху. */
pokerRouter.get('/history', async (req, res) => {
  const { userId } = auth(res);
  const { limit } = parse(historySchema, req.query);
  res.json({ hands: await poker.history(userId, limit) });
});

// ---------------------------------------------------------------------------
// Комнаты — общие столы для нескольких игроков и ботов
// ---------------------------------------------------------------------------

/** GET /api/poker/rooms — открытые комнаты и правила. */
pokerRouter.get('/rooms', async (_req, res) => {
  res.json(await rooms.listRooms(auth(res).userId));
});

/** POST /api/poker/rooms { name?, seats, bots, buyIn, requestId } — создать комнату и сесть за стол. */
pokerRouter.post('/rooms', async (req, res) => {
  const { userId } = auth(res);
  const result = await rooms.createRoom(userId, parse(createRoomSchema, req.body));
  res.status(result.repeated ? 200 : 201).json(result);
});

/** GET /api/poker/rooms/:id?since=версия — стол; 204, если с этой версии ничего не изменилось. */
pokerRouter.get('/rooms/:id', async (req, res) => {
  const { userId } = auth(res);
  const { since } = parse(sinceSchema, req.query);
  const result = await rooms.getRoom(roomId(req.params.id), userId, since);
  if (result) res.json(result);
  else res.status(204).end();
});

/** POST /api/poker/rooms/:id/join { seat?, buyIn, requestId } — сесть на свободное место. */
pokerRouter.post('/rooms/:id/join', async (req, res) => {
  const { userId } = auth(res);
  const result = await rooms.joinRoom(roomId(req.params.id), userId, parse(joinSchema, req.body));
  res.status(result.repeated ? 200 : 201).json(result);
});

/** POST /api/poker/rooms/:id/action { type, amount? } — ход за общим столом. */
pokerRouter.post('/rooms/:id/action', async (req, res) => {
  const { userId } = auth(res);
  res.json(await rooms.roomAction(roomId(req.params.id), userId, toAction(parse(actionSchema, req.body))));
});

/** POST /api/poker/rooms/:id/leave — встать из-за стола. */
pokerRouter.post('/rooms/:id/leave', async (req, res) => {
  res.json(await rooms.roomLeave(roomId(req.params.id), auth(res).userId));
});

/** POST /api/poker/rooms/:id/away { away } — пропускать раздачи или вернуться в игру. */
pokerRouter.post('/rooms/:id/away', async (req, res) => {
  const { userId } = auth(res);
  res.json(await rooms.roomAway(roomId(req.params.id), userId, parse(awaySchema, req.body).away));
});

/** POST /api/poker/rooms/:id/seats — владелец добавляет место. */
pokerRouter.post('/rooms/:id/seats', async (req, res) => {
  res.json(await rooms.roomAddSeat(roomId(req.params.id), auth(res).userId));
});

/** POST /api/poker/rooms/:id/bots { seat? } — владелец сажает бота. */
pokerRouter.post('/rooms/:id/bots', async (req, res) => {
  const { userId } = auth(res);
  res.json(await rooms.roomAddBot(roomId(req.params.id), userId, parse(addBotSchema, req.body).seat));
});

/** DELETE /api/poker/rooms/:id/bots/:seat — владелец убирает бота. */
pokerRouter.delete('/rooms/:id/bots/:seat', async (req, res) => {
  res.json(await rooms.roomRemoveBot(roomId(req.params.id), auth(res).userId, seatParam(req.params.seat)));
});
