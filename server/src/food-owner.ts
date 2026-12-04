import type Database from 'better-sqlite3';

// The local food-search owner rule: a foods row is visible when it belongs to
// the signed-in caller or has no owner. One bound parameter, the caller id.
// `alias` is a fixed identifier, never request data.
export function foodVisibleToCaller(alias: 'f' | '' = ''): string {
  const column = alias ? `${alias}.user_id` : 'user_id';
  return `(${column} = ? OR ${column} IS NULL)`;
}

export function findVisibleFoodId(db: Database.Database, id: number, userId: number): number | null {
  return db.prepare<[number, number], { id: number }>(
    `SELECT id FROM foods WHERE id = ? AND ${foodVisibleToCaller()}`
  ).get(id, userId)?.id ?? null;
}

// Meal links leave missing ids for the foreign key to reject.
export function acceptedFoodId(
  db: Database.Database,
  foodId: unknown,
  userId: number,
): number | null {
  if (foodId == null || foodId === '') return null;
  const id = Number(foodId);
  const visible = findVisibleFoodId(db, id, userId);
  if (visible != null) return visible;
  const exists = db.prepare('SELECT id FROM foods WHERE id = ?').get(id);
  return exists ? null : id;
}
