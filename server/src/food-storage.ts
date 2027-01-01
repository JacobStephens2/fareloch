import { caloriesFromMacros } from './nutrition.js';
import type Database from 'better-sqlite3';
import type { ExternalBarcodeCandidate, ExternalFoodCandidate } from './external-food-lookup.js';

type FoodOwner = number | null;
type FoodId = string | number | bigint;

interface FoodInput {
  name?: string | null;
  brand?: string | null;
  barcode?: string | null;
  servingSize?: number | null;
  servingUnit?: string | null;
  calories?: number | null;
  carbsG?: number | null;
  proteinG?: number | null;
  fatG?: number | null;
  fiberG?: number | null;
  sugarG?: number | null;
}

interface ExternalFoodInput extends FoodInput {
  source?: string | null;
  sourceId?: string | number | null;
  measures?: ExternalFoodCandidate['measures'] | null;
}

interface StoredFood {
  id: number;
  user_id: FoodOwner;
  name: string;
  brand: string | null;
  barcode: string | null;
  serving_size: number;
  serving_unit: string;
  calories: number;
  carbs_g: number;
  protein_g: number;
  fat_g: number;
  fiber_g: number;
  sugar_g: number;
  source: string;
  source_id: string | null;
  measures: string | null;
  created_at: string | null;
}

interface FoodInsert extends Omit<StoredFood, 'id' | 'created_at' | 'name' | 'source_id'> {
  name: string | null;
  source_id: string | number | null;
}

export function searchSavedFoods(db: Database.Database, userId: number, query: string) {
  const match = `%${query}%`;
  return db.prepare<[number, string, string, number], StoredFood>(`
    SELECT * FROM foods
    WHERE ${foodVisibleToCaller()}
      AND (name LIKE ? OR brand LIKE ?)
    ORDER BY CASE WHEN user_id = ? THEN 0 ELSE 1 END, name
    LIMIT 20
  `).all(userId, match, match, userId);
}

export function listRecentFoods(db: Database.Database, userId: number) {
  return db.prepare<[number, number], StoredFood>(`
    SELECT DISTINCT f.* FROM foods f
    JOIN meal_logs m ON (m.food_id = f.id)
    WHERE m.user_id = ? AND ${foodVisibleToCaller('f')}
    ORDER BY m.created_at DESC
    LIMIT 20
  `).all(userId, userId);
}

export function listMyFoods(db: Database.Database, userId: number) {
  return db.prepare<[number], StoredFood>(
    "SELECT * FROM foods WHERE user_id = ? AND source = 'manual' ORDER BY name",
  ).all(userId);
}

export function listEnteredFoods(db: Database.Database, userId: number) {
  return db.prepare<[number, number], StoredFood>(`
    SELECT f.* FROM (
      SELECT DISTINCT food_id FROM meal_logs WHERE user_id = ? AND food_id IS NOT NULL
    ) logged
    JOIN foods f ON f.id = logged.food_id
    WHERE ${foodVisibleToCaller('f')}
    ORDER BY f.name, f.id
  `).all(userId, userId);
}

function foodValuesWithDefaults(input: FoodInput) {
  return {
    brand: input.brand || null,
    barcode: input.barcode || null,
    serving_size: input.servingSize || 1,
    serving_unit: input.servingUnit || 'serving',
    calories: input.calories || 0,
    carbs_g: input.carbsG || 0,
    protein_g: input.proteinG || 0,
    fat_g: input.fatG || 0,
    fiber_g: input.fiberG || 0,
    sugar_g: input.sugarG || 0,
  };
}

function insertFood(db: Database.Database, food: FoodInsert) {
  const result = db.prepare<FoodInsert>(`
    INSERT INTO foods (user_id, name, brand, barcode, serving_size, serving_unit,
                       calories, carbs_g, protein_g, fat_g, fiber_g, sugar_g, source, source_id, measures)
    VALUES (@user_id, @name, @brand, @barcode, @serving_size, @serving_unit,
            @calories, @carbs_g, @protein_g, @fat_g, @fiber_g, @sugar_g, @source, @source_id, @measures)
  `).safeIntegers().run(food);
  if (result.changes !== 1) throw new Error('Expected one Food row to be inserted');
  // Keep the exact SQLite ID for readback, even beyond JavaScript's safe integer range.
  return result.lastInsertRowid;
}

function findOwnedFood(db: Database.Database, userId: number, id: FoodId) {
  return db.prepare<[FoodId, number], StoredFood>(
    'SELECT * FROM foods WHERE id = ? AND user_id = ?',
  ).get(id, userId);
}

function readSavedFood(db: Database.Database, userId: number, id: FoodId) {
  const food = findOwnedFood(db, userId, id);
  if (!food) throw new Error('Could not read back saved Food');
  return food;
}

export function createCustomFood(db: Database.Database, userId: number, input: FoodInput & { name: string }) {
  return db.transaction(() => {
    const id = insertFood(db, {
      ...foodValuesWithDefaults(input),
      user_id: userId,
      name: input.name,
      calories: input.calories ?? caloriesFromMacros(input.carbsG ?? 0, input.proteinG ?? 0, input.fatG ?? 0),
      source: 'manual',
      source_id: null,
      measures: null,
    });
    return readSavedFood(db, userId, id);
  })();
}

export function updateFood(db: Database.Database, userId: number, id: FoodId, input: FoodInput) {
  return db.transaction(() => {
    if (!findOwnedFood(db, userId, id)) return undefined;

    db.prepare<FoodInput & { id: FoodId; userId: number }>(`
      UPDATE foods SET
        name = COALESCE(@name, name), brand = COALESCE(@brand, brand), barcode = COALESCE(@barcode, barcode),
        serving_size = COALESCE(@servingSize, serving_size), serving_unit = COALESCE(@servingUnit, serving_unit),
        calories = COALESCE(@calories, calories), carbs_g = COALESCE(@carbsG, carbs_g),
        protein_g = COALESCE(@proteinG, protein_g), fat_g = COALESCE(@fatG, fat_g),
        fiber_g = COALESCE(@fiberG, fiber_g), sugar_g = COALESCE(@sugarG, sugar_g)
      WHERE id = @id AND user_id = @userId
    `).run({
      id,
      userId,
      name: input.name ?? null,
      brand: input.brand ?? null,
      barcode: input.barcode ?? null,
      servingSize: input.servingSize ?? null,
      servingUnit: input.servingUnit ?? null,
      calories: input.calories ?? null,
      carbsG: input.carbsG ?? null,
      proteinG: input.proteinG ?? null,
      fatG: input.fatG ?? null,
      fiberG: input.fiberG ?? null,
      sugarG: input.sugarG ?? null,
    });
    return readSavedFood(db, userId, id);
  }).immediate();
}

export function deleteFood(db: Database.Database, userId: number, id: FoodId) {
  return db.prepare<[FoodId, number]>('DELETE FROM foods WHERE id = ? AND user_id = ?')
    .run(id, userId).changes > 0;
}

export function saveExternalFood(db: Database.Database, userId: number, input: ExternalFoodInput) {
  return db.transaction(() => {
    if (input.sourceId) {
      const existing = db.prepare<[string | null, string | number, number], StoredFood>(
        'SELECT * FROM foods WHERE source = ? AND source_id = ? AND user_id = ?',
      ).get(input.source ?? null, input.sourceId, userId);
      if (existing) return existing;
    }

    const id = insertFood(db, {
      ...foodValuesWithDefaults(input),
      user_id: userId,
      name: input.name ?? null,
      source: input.source || 'manual',
      source_id: input.sourceId || null,
      measures: input.measures && input.measures.length > 0 ? JSON.stringify(input.measures) : null,
    });
    return readSavedFood(db, userId, id);
  }).immediate();
}

export function findBarcodeFood(db: Database.Database, owner: FoodOwner, barcode: string) {
  return db.prepare<[string, FoodOwner], StoredFood>(
    'SELECT * FROM foods WHERE barcode = ? AND user_id IS ?',
  ).get(barcode, owner);
}

type BarcodeFill = { inserted: true; id: number | bigint } | { inserted: false; food: StoredFood };

export function cacheBarcodeFood(
  db: Database.Database,
  owner: FoodOwner,
  candidate: ExternalBarcodeCandidate,
): BarcodeFill {
  return db.transaction((): BarcodeFill => {
    const food = findBarcodeFood(db, owner, candidate.barcode);
    if (food) return { inserted: false, food };

    const id = insertFood(db, {
      ...candidate,
      user_id: owner,
      measures: candidate.measures ? JSON.stringify(candidate.measures) : null,
    });
    return { inserted: true, id };
  }).immediate();
}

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

export function getVisibleFood(db: Database.Database, userId: number, id: number) {
  return db.prepare<[number, number], StoredFood>(
    `SELECT * FROM foods WHERE id = ? AND ${foodVisibleToCaller()}`
  ).get(id, userId);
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
