import { randomInt } from 'node:crypto';
import type { Queryable } from '../storage/db.ts';
import { HttpError } from '../http.ts';

export interface SkinRow {
  item_code: string;
  item_name: string;
  item_rarity: string;
  skin_number: number | null;
  model: string | null;
  skin_variant_code: string | null;
  wear: string | null;
  startrack: boolean | null;
  skin_price: number | null;
}

export const skinFields = `i.code AS item_code, i.name AS item_name, i.rarity AS item_rarity,
  i.skin_number, i.model, sv.code AS skin_variant_code, sv.wear, sv.startrack, sv.price AS skin_price`;

export const skinImage = (number: number) => `assets/skins/${String(number).padStart(2, '0')}.webp?v=2`;

export function skinView(row: SkinRow) {
  const base = { code: row.item_code, name: row.item_name, rarity: row.item_rarity };
  if (!row.skin_number || !row.skin_variant_code) return base;
  return {
    ...base, model: row.model, image: skinImage(row.skin_number), variantCode: row.skin_variant_code,
    wear: row.wear, starTrack: row.startrack, price: row.skin_price,
  };
}

interface VariantRow extends SkinRow {
  item_id: number;
  skin_variant_code: string;
  skin_price: number;
}

const variantSelect = `SELECT sv.item_id, ${skinFields} FROM skin_variants sv JOIN items i ON i.id = sv.item_id`;

export async function listSkins(db: Queryable, itemIds?: number[]) {
  const { rows } = await db.query<VariantRow>(
    `${variantSelect} WHERE ($1::bigint[] IS NULL OR sv.item_id = ANY($1)) ORDER BY sv.price`, [itemIds ?? null],
  );
  return rows.map(skinView);
}

export async function getVariant(db: Queryable, code: string) {
  const { rows: [row] } = await db.query<VariantRow>(`${variantSelect} WHERE sv.code = $1`, [code]);
  if (!row) throw new HttpError(404, 'skin_not_found', 'Такого варианта скина нет');
  return row;
}

export async function pickVariant(db: Queryable, itemId: number) {
  const roll = randomInt(100);
  const wear = roll < 14 ? 'BS' : roll < 32 ? 'WW' : roll < 72 ? 'FT' : roll < 90 ? 'MW' : 'FN';
  const starTrack = randomInt(100) < 3;
  const { rows: [row] } = await db.query<VariantRow>(
    `${variantSelect} WHERE sv.item_id = $1 AND sv.wear = $2 AND sv.startrack = $3`, [itemId, wear, starTrack],
  );
  if (!row) throw new Error('Вариант для выпавшего скина отсутствует в каталоге');
  return row;
}

export const upgradeChance = (sourcePrice: number, targetPrice: number) =>
  Math.floor(sourcePrice * 9500 / targetPrice);
