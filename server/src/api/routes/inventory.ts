// /api/inventory, /api/upgrader, /api/history — коллекция, продажа (по одному и группой), Апгрейдер, история открытий.
import { Router } from 'express';
import { z } from 'zod';
import { parse, requestIdSchema } from '../../core/validation.ts';
import {
  listInventory,
  listOpenings,
  sellItem,
  sellMany,
  upgrade,
  upgradeLegacyItem,
  upgraderCatalog,
} from '../../application/inventory/inventory-service.ts';
import { auth } from '../middleware/session.ts';

// Монтируется в корень /api: вход проверяет auth(res) в каждом обработчике.
export const inventoryRouter = Router();

const idSchema = z.coerce.number({ error: 'Некорректный id' }).int('Некорректный id').positive('Некорректный id');
const variantCode = z.string().regex(/^[a-z0-9_]{1,64}$/);
const sellOrder = z.object({ requestId: requestIdSchema });
const bulkSellOrder = z.union([
  sellOrder.extend({
    inventoryItemIds: z.array(z.number().int().positive()).min(1).max(5)
      .refine(ids => new Set(ids).size === ids.length, 'Предметы не должны повторяться'),
  }),
  sellOrder.extend({ throughId: z.number().int().positive() }),
]);
const upgradeOrder = sellOrder.extend({
  variantCode,
  coinAmount: z.number().int().nonnegative().default(0),
  sourceIds: z.array(z.number().int().positive()).min(1).max(6)
    .refine(ids => new Set(ids).size === ids.length, 'Предметы не должны повторяться'),
});

const historyQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before: idSchema.optional(),
});

/** GET /api/inventory — коллекция игрока. */
inventoryRouter.get('/inventory', async (_req, res) => {
  res.json(await listInventory(auth(res).userId));
});

/** POST /api/inventory/:id/upgrade — бесплатное улучшение старого предмета до +1. */
inventoryRouter.post('/inventory/:id/upgrade', async (req, res) => {
  const { userId } = auth(res);
  res.json(await upgradeLegacyItem(userId, parse(idSchema, req.params.id)));
});

/** GET /api/upgrader/catalog — варианты скинов для Апгрейдера. */
inventoryRouter.get('/upgrader/catalog', async (_req, res) => {
  auth(res);
  res.json(await upgraderCatalog());
});

/** POST /api/inventory/:id/sell — продать скин. */
inventoryRouter.post('/inventory/:id/sell', async (req, res) => {
  const { userId } = auth(res);
  const id = parse(idSchema, req.params.id);
  const { requestId } = parse(sellOrder, req.body);
  res.json(await sellItem(userId, id, requestId));
});

/** POST /api/inventory/sell — продать несколько скинов: inventoryItemIds (до 5) или все до throughId. */
inventoryRouter.post('/inventory/sell', async (req, res) => {
  res.json(await sellMany(auth(res).userId, parse(bulkSellOrder, req.body)));
});

/** POST /api/upgrader — попытка апгрейда. */
inventoryRouter.post('/upgrader', async (req, res) => {
  const { userId } = auth(res);
  res.json(await upgrade(userId, parse(upgradeOrder, req.body)));
});

/** GET /api/history?limit=50&before=<id> — открытия игрока, новые сверху. */
inventoryRouter.get('/history', async (req, res) => {
  const { userId } = auth(res);
  res.json(await listOpenings(userId, parse(historyQuerySchema, req.query)));
});
