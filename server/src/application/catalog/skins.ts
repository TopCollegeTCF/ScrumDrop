// Каталог вариантов скинов в БД: выборки для ленты, Апгрейдера и выпадения из кейса.
import { AppError } from '../../core/errors.ts';
import { rollVariant, skinView, type SkinRow } from '../../domain/skins/variants.ts';
import type { Queryable } from '../../infrastructure/db.ts';

export const skinFields = `i.code AS item_code, i.name AS item_name, i.rarity AS item_rarity,
  i.skin_number, i.model, sv.code AS skin_variant_code, sv.wear, sv.startrack, sv.price AS skin_price`;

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
  if (!row) throw new AppError(404, 'skin_not_found', 'Такого варианта скина нет');
  return row;
}

/** Вариант выпавшего предмета: качество и StarTrack разыгрывает домен, здесь — строка из каталога. */
export async function pickVariant(db: Queryable, itemId: number) {
  const { wear, starTrack } = rollVariant();
  const { rows: [row] } = await db.query<VariantRow>(
    `${variantSelect} WHERE sv.item_id = $1 AND sv.wear = $2 AND sv.startrack = $3`, [itemId, wear, starTrack],
  );
  if (!row) throw new Error('Вариант для выпавшего скина отсутствует в каталоге');
  return row;
}
