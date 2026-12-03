import { randomInt } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.ts';
import { pool, withTransaction, type Queryable } from '../storage/db.ts';
import { HttpError, parse, requestIdSchema } from '../http.ts';
import { auth } from '../accounts/session.ts';
import { getVariant, listSkins, skinFields, skinView, upgradeChance, type SkinRow } from '../inventory/skins.ts';
import { toOpening } from './cases.ts';

// Монтируется в корень /api: вход проверяет auth(res) в каждом обработчике.
export const inventoryRouter = Router();

export interface InventoryRow extends SkinRow {
  id: number;
  upgrade_level: number;
  acquired_at: Date;
  upgraded_at: Date | null;
  case_code: string | null;
  case_name: string | null;
}

export const INVENTORY_SELECT = `
  SELECT ii.id, ii.upgrade_level, ii.acquired_at, ii.upgraded_at,
         ${skinFields},
         c.code AS case_code, c.name AS case_name
    FROM inventory_items ii
    JOIN items i ON i.id = ii.item_id
    LEFT JOIN skin_variants sv ON sv.code = ii.skin_variant_code
    LEFT JOIN case_openings o ON o.id = ii.opening_id
    LEFT JOIN cases c ON c.id = o.case_id`;

export function toInventoryItem(row: InventoryRow) {
  return {
    id: row.id,
    item: skinView(row),
    case: row.case_code ? { code: row.case_code, name: row.case_name } : null,
    price: row.skin_price ?? 5,
    upgradeLevel: row.upgrade_level,
    canUpgrade: !row.skin_variant_code && row.upgrade_level < config.maxUpgradeLevel,
    acquiredAt: row.acquired_at.toISOString(),
    upgradedAt: row.upgraded_at?.toISOString() ?? null,
  };
}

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

/**
 * GET /api/inventory — коллекция игрока.
 * items — каждый экземпляр (для Апгрейдера), summary — «Кристалл × 2» по предмету и уровню.
 */
inventoryRouter.get('/inventory', async (_req, res) => {
  const { userId } = auth(res);
  const { rows } = await pool.query<InventoryRow>(
    `${INVENTORY_SELECT} WHERE ii.user_id = $1 ORDER BY ii.acquired_at, ii.id`,
    [userId],
  );

  const summary = new Map<string, { code: string; name: string; rarity: string; upgradeLevel: number; count: number }>();
  for (const row of rows) {
    const key = row.skin_variant_code ?? `${row.item_code}:${row.upgrade_level}`;
    const entry = summary.get(key);
    if (entry) entry.count += 1;
    else {
      summary.set(key, {
        code: row.item_code,
        name: row.item_name,
        rarity: row.item_rarity,
        upgradeLevel: row.upgrade_level,
        count: 1,
      });
    }
  }

  res.json({ items: rows.map(toInventoryItem).reverse(), summary: [...summary.values()] });
});

/** POST /api/inventory/:id/upgrade — Апгрейдер: бесплатное улучшение предмета до +1. */
inventoryRouter.post('/inventory/:id/upgrade', async (req, res) => {
  const { userId } = auth(res);
  const id = parse(idSchema, req.params.id);

  const updated = await pool.query(
    `UPDATE inventory_items
        SET upgrade_level = upgrade_level + 1, upgraded_at = now()
      WHERE id = $1 AND user_id = $2 AND upgrade_level < $3 AND skin_variant_code IS NULL`,
    [id, userId, config.maxUpgradeLevel],
  );

  const { rows } = await pool.query<InventoryRow>(`${INVENTORY_SELECT} WHERE ii.id = $1 AND ii.user_id = $2`, [
    id,
    userId,
  ]);
  const row = rows[0];
  if (!row) throw new HttpError(404, 'item_not_found', 'Предмет не найден в вашей коллекции');
  if (row.skin_variant_code) throw new HttpError(409, 'use_upgrader', 'Для этого предмета выберите шанс в Апгрейдере');
  if (!updated.rowCount) throw new HttpError(409, 'already_upgraded', 'Этот предмет уже улучшен до максимума');

  res.json({ item: toInventoryItem(row) });
});

function skinOperation(
  userId: number, requestId: string, action: 'sell' | 'upgrade', payload: object,
  apply: (db: Queryable, balance: number) => Promise<{ data: object; balance: number }>,
) {
  return withTransaction(async db => {
    const { rows: [user] } = await db.query<{ balance: number }>('SELECT balance FROM users WHERE id = $1 FOR UPDATE', [userId]);
    const args = [userId, requestId, action, JSON.stringify(payload)];
    const { rows: [previous] } = await db.query<{ matches: boolean; result: object }>(
      `SELECT action = $3 AND payload = $4::jsonb AS matches, result
         FROM skin_operations WHERE user_id = $1 AND request_id = $2`, args,
    );
    if (previous) {
      if (!previous.matches) throw new HttpError(409, 'request_id_reused', 'Запрос уже использован для другой операции');
      return { ...previous.result, balance: user!.balance, repeated: true };
    }
    const { data, balance } = await apply(db, user!.balance);
    await db.query(
      'INSERT INTO skin_operations (user_id, request_id, action, payload, result) VALUES ($1, $2, $3, $4, $5)',
      [...args, JSON.stringify(data)],
    );
    return { ...data, balance, repeated: false };
  });
}

async function ownedItems(db: Queryable, userId: number, ids: number[]) {
  const { rows } = await db.query<InventoryRow>(
    `${INVENTORY_SELECT} WHERE ii.user_id = $1 AND ii.id = ANY($2::bigint[]) ORDER BY ii.id FOR UPDATE OF ii`, [userId, ids],
  );
  if (rows.length !== ids.length) throw new HttpError(404, 'item_not_found', 'Один из предметов уже недоступен в вашем инвентаре');
  return rows;
}

async function sellItems(db: Queryable, userId: number, balance: number, rows: InventoryRow[]) {
  const soldIds = rows.map(row => row.id);
  const price = rows.reduce((sum, row) => sum + (row.skin_price ?? 5), 0);
  const updatedBalance = balance + price;
  await db.query('DELETE FROM inventory_items WHERE user_id = $1 AND id = ANY($2::bigint[])', [userId, soldIds]);
  await db.query('UPDATE users SET balance = $2 WHERE id = $1', [userId, updatedBalance]);
  await db.query(`INSERT INTO transactions (user_id, type, amount, balance_after) VALUES ($1, 'skin_sell', $2, $3)`,
    [userId, price, updatedBalance]);
  return { price, soldIds, balance: updatedBalance };
}

async function grantSkin(db: Queryable, userId: number, item: Awaited<ReturnType<typeof getVariant>>) {
  const { rows: [row] } = await db.query<{ id: number }>(
    'INSERT INTO inventory_items (user_id, item_id, skin_variant_code) VALUES ($1, $2, $3) RETURNING id',
    [userId, item.item_id, item.skin_variant_code],
  );
  return row!.id;
}

inventoryRouter.get('/upgrader/catalog', async (_req, res) => {
  auth(res);
  res.json({ variants: await listSkins(pool) });
});

inventoryRouter.post('/inventory/:id/sell', async (req, res) => {
  const { userId } = auth(res);
  const id = parse(idSchema, req.params.id);
  const { requestId } = parse(sellOrder, req.body);
  const result = await skinOperation(userId, requestId, 'sell', { id }, async (db, balance) => {
    const rows = await ownedItems(db, userId, [id]);
    const sale = await sellItems(db, userId, balance, rows);
    return { data: { price: sale.price, item: skinView(rows[0]!) }, balance: sale.balance };
  });
  res.json(result);
});

inventoryRouter.post('/inventory/sell', async (req, res) => {
  const { userId } = auth(res);
  const { requestId, ...payload } = parse(bulkSellOrder, req.body);
  if ('inventoryItemIds' in payload) payload.inventoryItemIds.sort((a, b) => a - b);
  const result = await skinOperation(userId, requestId, 'sell', payload, async (db, balance) => {
    const rows = 'inventoryItemIds' in payload
      ? await ownedItems(db, userId, payload.inventoryItemIds)
      : (await db.query<InventoryRow>(
        `${INVENTORY_SELECT} WHERE ii.user_id = $1 AND ii.id <= $2 ORDER BY ii.id FOR UPDATE OF ii`,
        [userId, payload.throughId],
      )).rows;
    if (!rows.length) throw new HttpError(404, 'item_not_found', 'В инвентаре нет предметов для продажи');
    const sale = await sellItems(db, userId, balance, rows);
    return { data: { price: sale.price, soldIds: sale.soldIds }, balance: sale.balance };
  });
  res.json(result);
});

inventoryRouter.post('/upgrader', async (req, res) => {
  const { userId } = auth(res);
  const { requestId, variantCode: targetCode, sourceIds, coinAmount } = parse(upgradeOrder, req.body);
  sourceIds.sort((a, b) => a - b);
  const payload = coinAmount ? { sourceIds, targetCode, coinAmount } : { sourceIds, targetCode };
  const result = await skinOperation(userId, requestId, 'upgrade', payload, async (db, balance) => {
    if (coinAmount > balance) {
      throw new HttpError(402, 'insufficient_funds', 'Недостаточно монет для добавления к ставке', { balance });
    }
    const sources = await ownedItems(db, userId, sourceIds);
    const sourcePrice = sources.reduce((sum, item) => sum + (item.skin_price ?? 5), coinAmount);
    const target = await getVariant(db, targetCode);
    const chanceBps = upgradeChance(sourcePrice, target.skin_price);
    if (target.skin_price <= sourcePrice || chanceBps < 100 || chanceBps > 8500) {
      throw new HttpError(409, 'target_changed', 'Выберите более дорогую цель с шансом от 1% до 85%');
    }
    const roll = randomInt(10_000);
    const won = roll < chanceBps;
    const remaining = balance - coinAmount;
    if (coinAmount) {
      await db.query('UPDATE users SET balance = $2 WHERE id = $1', [userId, remaining]);
      await db.query(
        `INSERT INTO transactions (user_id, type, amount, balance_after) VALUES ($1, 'skin_upgrade', $2, $3)`,
        [userId, -coinAmount, remaining],
      );
    }
    await db.query('DELETE FROM inventory_items WHERE user_id = $1 AND id = ANY($2::bigint[])', [userId, sourceIds]);
    const inventoryItemId = won ? await grantSkin(db, userId, target) : null;
    return { data: { won, roll, chanceBps, coinAmount, target: skinView(target), inventoryItemId }, balance: remaining };
  });
  res.json(result);
});

/** GET /api/history?limit=50&before=<id> — открытия игрока, новые сверху. */
inventoryRouter.get('/history', async (req, res) => {
  const { userId } = auth(res);
  const query = parse(historyQuerySchema, req.query);
  const { rows } = await pool.query(
    `SELECT o.id, o.request_id, o.price, o.opened_at,
            c.code AS case_code, c.name AS case_name, c.image AS case_image,
            ${skinFields},
            ii.id AS inventory_item_id
       FROM case_openings o
       JOIN cases c ON c.id = o.case_id
       JOIN items i ON i.id = o.item_id
       LEFT JOIN skin_variants sv ON sv.code = o.skin_variant_code
       LEFT JOIN inventory_items ii ON ii.opening_id = o.id
      WHERE o.user_id = $1
        AND ($2::bigint IS NULL
             OR (o.opened_at, o.id) < (SELECT opened_at, id FROM case_openings WHERE id = $2 AND user_id = $1))
      ORDER BY o.opened_at DESC, o.id DESC
      LIMIT $3`,
    [userId, query.before ?? null, query.limit],
  );
  const openings = rows.map(toOpening);
  res.json({
    openings,
    nextBefore: openings.length === query.limit ? openings[openings.length - 1]!.id : null,
  });
});
