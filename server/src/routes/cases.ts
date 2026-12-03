import { randomInt, randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.ts';
import { pool, withTransaction } from '../storage/db.ts';
import type { Queryable } from '../storage/db.ts';
import { HttpError, parse, requestIdSchema } from '../http.ts';
import { REDIS_KEYS, redisDel, redisGet, redisSet } from '../storage/redis.ts';
import { auth } from '../accounts/session.ts';
import { listSkins, pickVariant, skinFields, skinImage, skinView, type SkinRow } from '../inventory/skins.ts';

export const casesRouter = Router();

interface CaseItem {
  id: number;
  code: string;
  name: string;
  rarity: string;
  skinNumber: number;
  model: string;
  weight: number;
}

interface CaseRow {
  id: number;
  code: string;
  name: string;
  price: number;
  image: string;
  items: CaseItem[];
}

const codeSchema = z.string().regex(/^[a-z0-9_]{1,64}$/);
const openSchema = z.object({ requestId: requestIdSchema.optional(), count: z.number().int().min(1).max(5).default(1) });

async function loadCases(db: Queryable, code?: string): Promise<CaseRow[]> {
  const { rows } = await db.query<CaseRow>(
    `SELECT c.id, c.code, c.name, c.price, c.image,
            json_agg(json_build_object('id', i.id, 'code', i.code, 'name', i.name,
                                       'rarity', i.rarity, 'weight', ci.weight,
                                       'skinNumber', i.skin_number, 'model', i.model)
                     ORDER BY ci.weight DESC, i.id) AS items
       FROM cases c
       JOIN case_items ci ON ci.case_id = c.id
       JOIN items i ON i.id = ci.item_id
      WHERE c.is_active AND ci.is_active AND i.skin_number IS NOT NULL AND ($1::text IS NULL OR c.code = $1)
      GROUP BY c.id
      ORDER BY c.sort_order, c.id`,
    [code ?? null],
  );
  return rows;
}

function toPublicCase(row: CaseRow) {
  const total = row.items.reduce((sum, item) => sum + item.weight, 0);
  return {
    code: row.code,
    name: row.name,
    price: row.price,
    image: row.image,
    items: row.items.map((item) => ({
      code: item.code,
      name: item.name,
      rarity: item.rarity,
      model: item.model,
      image: skinImage(item.skinNumber),
      chance: item.weight / total,
    })),
  };
}

type PublicCase = ReturnType<typeof toPublicCase>;

/**
 * Публичный каталог читается часто, меняется редко — держим его в Redis с TTL.
 * При недоступности Redis или битом кэшеидем напрямую в PostgreSQL.
 */
async function loadPublicCases(): Promise<PublicCase[]> {
  const cached = await redisGet(REDIS_KEYS.cases);
  if (cached) {
    try {
      const parsed = JSON.parse(cached) as PublicCase[];
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // Повреждённый кэш просто перезаписываем свежими данными.
    }
  }
  const cases = (await loadCases(pool)).map(toPublicCase);
  await redisSet(REDIS_KEYS.cases, JSON.stringify(cases), config.cacheTtlSeconds);
  return cases;
}

/** Вызываем после миграций/сидов: каталог не должен остаться устаревшим. */
export async function invalidateCasesCache(): Promise<void> {
  await redisDel(REDIS_KEYS.cases);
}

/** Случайный предмет с учётом весов; crypto.randomInt — криптостойкий ГСЧ. */
function pickItem(items: CaseItem[]): CaseItem {
  const total = items.reduce((sum, item) => sum + item.weight, 0);
  let roll = randomInt(total);
  for (const item of items) {
    if (roll < item.weight) return item;
    roll -= item.weight;
  }
  return items[items.length - 1]!;
}

async function findCase(code: string): Promise<CaseRow> {
  const parsed = codeSchema.safeParse(code);
  const row = parsed.success ? (await loadCases(pool, parsed.data))[0] : undefined;
  if (!row) throw new HttpError(404, 'case_not_found', 'Такого кейса нет');
  return row;
}

interface OpeningRow extends SkinRow {
  id: number;
  request_id: string;
  price: number;
  opened_at: Date;
  case_code: string;
  case_name: string;
  case_image: string;
  inventory_item_id: number | null;
}

export function toOpening(row: OpeningRow) {
  return {
    id: row.id,
    requestId: row.request_id,
    price: row.price,
    openedAt: row.opened_at.toISOString(),
    case: { code: row.case_code, name: row.case_name, image: row.case_image },
    item: skinView(row),
    inventoryItemId: row.inventory_item_id,
  };
}

async function findBatch(db: Queryable, userId: number, requestId: string) {
  const { rows } = await db.query<OpeningRow & { batch_id: string | null }>(
    `SELECT o.id, o.request_id, o.price, o.opened_at,
            c.code AS case_code, c.name AS case_name, c.image AS case_image,
            ${skinFields},
            ii.id AS inventory_item_id, o.batch_id
       FROM case_openings o
       JOIN cases c ON c.id = o.case_id
       JOIN items i ON i.id = o.item_id
       LEFT JOIN skin_variants sv ON sv.code = o.skin_variant_code
       LEFT JOIN inventory_items ii ON ii.opening_id = o.id
      WHERE o.user_id = $1 AND (o.request_id = $2 OR o.batch_id = $2)
      ORDER BY o.batch_position, o.id`,
    [userId, requestId],
  );
  return rows;
}

/** GET /api/cases — каталог: цена, картинка, предметы, редкость и шанс (кэш Redis). */
casesRouter.get('/', async (_req, res) => {
  res.json({ cases: await loadPublicCases() });
});

/** GET /api/cases/:code — один кейс из того же кэша. */
casesRouter.get('/:code', async (req, res) => {
  const parsed = codeSchema.safeParse(req.params.code);
  const box = parsed.success ? (await loadPublicCases()).find((item) => item.code === parsed.data) : undefined;
  if (!box) throw new HttpError(404, 'case_not_found', 'Такого кейса нет');
  res.json({ case: box });
});

/**
 * POST /api/cases/:code/open — открыть кейс.
 *
 * В одной транзакции БД: запись открытия, списание цены с журналом, предмет в инвентарь.
 * requestId (UUID от клиента) делает запрос идемпотентным: повтор вернёт прежний результат,
 * не списав монеты второй раз.
 */
casesRouter.post('/:code/open', async (req, res) => {
  const { userId } = auth(res);
  const body = parse(openSchema, req.body);
  const requestId = body.requestId ?? randomUUID();
  const box = await findCase(req.params.code);

  const result = await withTransaction(async (db) => {
    const { rows: [user] } = await db.query<{ balance: number }>('SELECT balance FROM users WHERE id = $1 FOR UPDATE', [userId]);
    let balance = user!.balance;
    const existing = await findBatch(db, userId, requestId);
    if (existing.length) {
      const first = existing[0]!;
      if (existing.length !== body.count || first.case_code !== box.code || (first.batch_id ?? first.request_id) !== requestId) {
        throw new HttpError(409, 'request_id_reused', 'Этот requestId уже использован для другого открытия');
      }
      const openings = existing.map(toOpening);
      return { opening: openings[0], openings, balance, repeated: true };
    }

    const price = box.price * body.count;
    if (balance < price) {
      throw new HttpError(402, 'insufficient_funds', `Недостаточно монет. Для открытия нужно ${price}.`, { price, balance });
    }

    const openings = [];
    for (let position = 0; position < body.count; position++) {
      const item = pickItem(box.items);
      const variant = await pickVariant(db, item.id);
      const individualRequestId = position === 0 ? requestId : randomUUID();
      const { rows: [opening] } = await db.query<{ id: number; opened_at: Date }>(
        `INSERT INTO case_openings (user_id, case_id, item_id, request_id, price,
                                    skin_variant_code, batch_id, batch_position)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, opened_at`,
        [userId, box.id, item.id, individualRequestId, box.price, variant.skin_variant_code, requestId, position],
      );
      balance -= box.price;
      await db.query(
        `INSERT INTO transactions (user_id, opening_id, type, amount, balance_after)
         VALUES ($1, $2, 'case_open', -$3::bigint, $4)`,
        [userId, opening!.id, box.price, balance],
      );
      const { rows: [inventory] } = await db.query<{ id: number }>(
        `INSERT INTO inventory_items (user_id, item_id, opening_id, acquired_at, skin_variant_code)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [userId, item.id, opening!.id, opening!.opened_at, variant.skin_variant_code],
      );
      openings.push(toOpening({
        ...variant, id: opening!.id, request_id: individualRequestId, price: box.price,
        opened_at: opening!.opened_at, case_code: box.code, case_name: box.name, case_image: box.image,
        inventory_item_id: inventory!.id,
      }));
    }
    await db.query('UPDATE users SET balance = $2 WHERE id = $1', [userId, balance]);
    return { opening: openings[0], openings, balance, repeated: false };
  });

  const reelItems = await listSkins(pool, box.items.map(item => item.id));
  res.status(result.repeated ? 200 : 201).json({ ...result, reelItems });
});
