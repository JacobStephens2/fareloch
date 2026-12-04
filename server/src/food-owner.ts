import type Database from 'better-sqlite3';

// The local food-search owner rule: a foods row is visible when it belongs to
// the signed-in caller or has no owner. One bound parameter, the caller id.
// `alias` is a fixed identifier, never request data.
export function foodVisibleToCaller(alias: 'f' | '' = ''): string {
  const column = alias ? `${alias}.user_id` : 'user_id';
  return `(${column} = ? OR ${column} IS NULL)`;
}

function parseFoodId(foodId: unknown): number | null {
  return foodId == null || foodId === '' ? null : Number(foodId);
}

function isFoodVisible(db: Database.Database, id: number, userId: number): boolean {
  return db.prepare<[number, number]>(
    `SELECT 1 FROM foods WHERE id = ? AND ${foodVisibleToCaller()}`
  ).get(id, userId) != null;
}

export function findVisibleFoodId(db: Database.Database, foodId: unknown, userId: number): number | null {
  const id = parseFoodId(foodId);
  return id != null && isFoodVisible(db, id, userId) ? id : null;
}

// Meal links leave missing ids for the foreign key to reject.
export function acceptedFoodId(
  db: Database.Database,
  foodId: unknown,
  userId: number,
): number | null {
  const id = parseFoodId(foodId);
  if (id == null) return null;
  if (isFoodVisible(db, id, userId)) return id;
  const exists = db.prepare('SELECT id FROM foods WHERE id = ?').get(id);
  return exists ? null : id;
}
