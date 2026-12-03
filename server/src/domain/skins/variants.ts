// Скины: как предмет выглядит для игрока, какое качество выпадает и шанс Апгрейдера.
import { randomInt } from 'node:crypto';

/** Предмет со скином, как его отдаёт выборка из каталога (items + skin_variants). */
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

export type Wear = 'BS' | 'WW' | 'FT' | 'MW' | 'FN';

export const skinImage = (number: number) => `assets/skins/${String(number).padStart(2, '0')}.webp?v=2`;

/** Предмет для интерфейса. Предмет без скина (старые коллекционные) — только код, имя и редкость. */
export function skinView(row: SkinRow) {
  const base = { code: row.item_code, name: row.item_name, rarity: row.item_rarity };
  if (!row.skin_number || !row.skin_variant_code) return base;
  return {
    ...base, model: row.model, image: skinImage(row.skin_number), variantCode: row.skin_variant_code,
    wear: row.wear, starTrack: row.startrack, price: row.skin_price,
  };
}

/** Качество выпавшего скина: BS 14%, WW 18%, FT 40%, MW 18%, FN 10%; StarTrack — 3%. */
export function rollVariant(): { wear: Wear; starTrack: boolean } {
  const roll = randomInt(100);
  const wear = roll < 14 ? 'BS' : roll < 32 ? 'WW' : roll < 72 ? 'FT' : roll < 90 ? 'MW' : 'FN';
  return { wear, starTrack: randomInt(100) < 3 };
}

/** Шанс Апгрейдера в сотых долях процента: 95% «честного» шанса по цене. */
export const upgradeChance = (sourcePrice: number, targetPrice: number) =>
  Math.floor(sourcePrice * 9500 / targetPrice);

/** Бросок Апгрейдера: число 0…9999, победа — если оно меньше шанса в сотых долях процента. */
export function rollUpgrade(chanceBps: number): { roll: number; won: boolean } {
  const roll = randomInt(10_000);
  return { roll, won: roll < chanceBps };
}
