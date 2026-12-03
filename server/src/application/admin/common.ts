// Общие мелочи админ-сервисов.

export const iso = (date: Date | null) => (date ? date.toISOString() : null);

/** Лента с «Показать ещё»: берём на одну строку больше, чтобы узнать, есть ли продолжение. */
export function pageOf<Row, Item>(rows: Row[], limit: number, map: (row: Row) => Item) {
  return { items: rows.slice(0, limit).map(map), hasMore: rows.length > limit };
}

export type Page = { limit: number; offset: number };
