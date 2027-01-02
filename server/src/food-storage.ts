import type Database from 'better-sqlite3';
import type { ExternalBarcodeCandidate, ExternalFoodCandidate } from './external-food-lookup.js';
import { caloriesFromMacros, isFalseZero, isZeroFood, scaleFacts, servingGrams, settlePer100, type Macros, type NutritionFacts } from './nutrition.js';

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

export interface StoredFood {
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
  // Comma-separated nutrition columns whose stored 0 stands for a number nobody knows.
  not_known: string | null;
  // When a food service last gave these numbers, or the owner first changed them.
  // Null for custom foods and for rows older than this column.
  fetched_at: string | null;
  created_at: string | null;
}

const nutritionColumns = {
  calories: 'calories', carbs_g: 'carbsG', protein_g: 'proteinG', fat_g: 'fatG', fiber_g: 'fiberG', sugar_g: 'sugarG',
} as const satisfies Record<string, keyof NutritionFacts>;
type NutritionColumn = keyof typeof nutritionColumns;
const nutritionColumnNames = Object.keys(nutritionColumns) as NutritionColumn[];

// The columns cannot hold NULL, so an unknown number is stored as 0 and named in not_known.
function nutritionValues(facts: Partial<NutritionFacts>) {
  const unknown = nutritionColumnNames.filter(column => facts[nutritionColumns[column]] === null);
  return {
    ...Object.fromEntries(nutritionColumnNames.map(column => [column, facts[nutritionColumns[column]] || 0])) as Record<NutritionColumn, number>,
    not_known: unknown.join(',') || null,
  };
}

interface FoodInsert extends Omit<StoredFood, 'id' | 'created_at' | 'fetched_at' | 'name' | 'source_id'> {
  name: string | null;
  source_id: string | number | null;
}

// FatSecret lets us keep its food data for a day. A shared barcode row older than that is no longer
// offered, and the next scan fetches it again in place. Rows are never deleted: meals take their name from them.
const expiredSharedFood = `(source = 'fatsecret' AND user_id IS NULL
  AND COALESCE(fetched_at, created_at) <= datetime('now', '-24 hours'))`;

export function searchSavedFoods(db: Database.Database, userId: number, query: string) {
  const match = `%${query}%`;
  return db.prepare<[number, string, string, number], StoredFood>(`
    SELECT * FROM foods
    WHERE ${foodVisibleToCaller()}
      AND (name LIKE ? OR brand LIKE ?)
      AND NOT ${expiredSharedFood}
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

// The caller's Foods that no Meal uses yet. With the Entered Foods, these are all they have saved.
export function listUnenteredFoods(db: Database.Database, userId: number) {
  return db.prepare<[number, number], StoredFood>(`
    SELECT * FROM foods WHERE user_id = ?
      AND id NOT IN (SELECT food_id FROM meal_logs WHERE user_id = ? AND food_id IS NOT NULL)
    ORDER BY name, id
  `).all(userId, userId);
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
    ...nutritionValues(input),
  };
}

function insertFood(db: Database.Database, food: FoodInsert, fetched = false) {
  const result = db.prepare<FoodInsert & { fetched: number }>(`
    INSERT INTO foods (user_id, name, brand, barcode, serving_size, serving_unit,
                       calories, carbs_g, protein_g, fat_g, fiber_g, sugar_g, source, source_id, measures,
                       not_known, fetched_at)
    VALUES (@user_id, @name, @brand, @barcode, @serving_size, @serving_unit,
            @calories, @carbs_g, @protein_g, @fat_g, @fiber_g, @sugar_g, @source, @source_id, @measures,
            @not_known, CASE WHEN @fetched THEN datetime('now') END)
  `).safeIntegers().run({ ...food, fetched: fetched ? 1 : 0 });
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
  const { carbsG, proteinG, fatG } = input;
  // Grams give the calories when they are left out, unless the caller says a gram figure is not known.
  const calories = input.calories ?? ([carbsG, proteinG, fatG].includes(null) ? null : caloriesFromMacros(carbsG ?? 0, proteinG ?? 0, fatG ?? 0));
  return db.transaction(() => {
    const id = insertFood(db, {
      ...foodValuesWithDefaults({ ...input, calories }),
      user_id: userId,
      name: input.name,
      source: 'manual',
      source_id: null,
      measures: null,
    });
    return readSavedFood(db, userId, id);
  })();
}

export function updateFood(db: Database.Database, userId: number, id: FoodId, input: FoodInput) {
  return db.transaction(() => {
    const food = findOwnedFood(db, userId, id);
    if (!food) return undefined;
    // A number the caller supplies is known from now on.
    const numbers = [input.servingSize, input.servingUnit, ...Object.values(nutritionColumns).map(field => input[field])];
    const stillUnknown = food.not_known?.split(',').filter(column => input[nutritionColumns[column as NutritionColumn]] == null);

    db.prepare<FoodInput & { id: FoodId; userId: number; notKnown: string | null; edited: number }>(`
      UPDATE foods SET
        not_known = @notKnown,
        -- The owner's numbers are not an old row's, so nothing corrects them.
        fetched_at = CASE WHEN @edited AND source <> 'manual' THEN COALESCE(fetched_at, datetime('now')) ELSE fetched_at END,
        name = COALESCE(@name, name), brand = COALESCE(@brand, brand), barcode = COALESCE(@barcode, barcode),
        serving_size = COALESCE(@servingSize, serving_size), serving_unit = COALESCE(@servingUnit, serving_unit),
        calories = COALESCE(@calories, calories), carbs_g = COALESCE(@carbsG, carbs_g),
        protein_g = COALESCE(@proteinG, protein_g), fat_g = COALESCE(@fatG, fat_g),
        fiber_g = COALESCE(@fiberG, fiber_g), sugar_g = COALESCE(@sugarG, sugar_g)
      WHERE id = @id AND user_id = @userId
    `).run({
      id,
      userId,
      notKnown: stillUnknown?.join(',') || null,
      edited: numbers.some(value => value != null) ? 1 : 0,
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

// Open Food Facts identifies a product by barcode, which one source pads with zeros and another does not.
function barcodeForms(code: string): string[] {
  if (!/^\d{8,14}$/.test(code)) return [code];
  const digits = code.replace(/^0+/, '');
  return [...new Set([code, ...[8, 12, 13, 14].filter(length => length >= digits.length).map(length => digits.padStart(length, '0'))])];
}

const providerSources = ['openfoodfacts', 'usda', 'fatsecret'];

export type SavedNumbers = Pick<StoredFood, NutritionColumn | 'name' | 'serving_size' | 'serving_unit' | 'source' | 'not_known' | 'fetched_at'>;

function factsPer100(food: SavedNumbers, grams: number): NutritionFacts {
  return scaleFacts({
    calories: food.calories, carbsG: food.carbs_g, proteinG: food.protein_g, fatG: food.fat_g,
    fiberG: food.fiber_g, sugarG: food.sugar_g,
  }, 100 / grams);
}

const holdsNothing = (food: SavedNumbers) => !food.calories && !food.carbs_g && !food.protein_g && !food.fat_g;

function isBlank(food: SavedNumbers): boolean {
  if (!providerSources.includes(food.source)) return false;
  if (food.not_known?.split(',').includes('calories')) return true;
  // Older rows stored 0 for missing numbers, so an all-zero one may never have had any,
  // and one with macros but 0 kcal may only lack its energy.
  if (food.fetched_at || food.calories) return false;
  return holdsNothing(food) ? !isZeroFood(food.name)
    : isFalseZero(factsPer100(food, servingGrams(food.serving_size, food.serving_unit) ?? 100));
}

// The columns of a saved row that nobody knows, those of older rows that did not record it included.
export function notKnownColumns(food: SavedNumbers): string | null {
  if (food.not_known || !isBlank(food)) return food.not_known;
  return holdsNothing(food) ? 'calories,carbs_g,protein_g,fat_g' : 'calories';
}

// Fibre and sugar are not part of a meal's macros.
export function unknownMacros(food: SavedNumbers): (keyof Macros)[] {
  const unknown = notKnownColumns(food)?.split(',') ?? [];
  return (['calories', 'carbs_g', 'protein_g', 'fat_g'] as const)
    .filter(column => unknown.includes(column)).map(column => nutritionColumns[column]);
}

function looksImpossible(food: StoredFood): boolean {
  const grams = servingGrams(food.serving_size, food.serving_unit);
  if (food.fetched_at || !grams || !providerSources.includes(food.source)) return false;
  const liquid = food.serving_unit.toLowerCase().startsWith('ml');
  return settlePer100(factsPer100(food, grams), { name: food.name, liquid }).calories === null;
}

function isExpired(db: Database.Database, food: StoredFood): boolean {
  return db.prepare<[number]>(`SELECT 1 FROM foods WHERE id = ? AND ${expiredSharedFood}`).get(food.id) !== undefined;
}

// What a cached barcode row is good for: use it, replace it when a source answers, or never use it as it stands.
export function barcodeFoodState(db: Database.Database, food: StoredFood): 'usable' | 'doubtful' | 'unusable' {
  if (isBlank(food) || isExpired(db, food)) return 'unusable';
  return looksImpossible(food) ? 'doubtful' : 'usable';
}

function isLinked(db: Database.Database, id: number): boolean {
  return db.prepare<[number, number]>(`
    SELECT 1 WHERE EXISTS (SELECT 1 FROM meal_logs WHERE food_id = ?)
      OR EXISTS (SELECT 1 FROM recipe_ingredients WHERE food_id = ?)
  `).get(id, id) !== undefined;
}

type FetchedFood = Pick<StoredFood, 'brand' | 'serving_size' | 'serving_unit' | 'measures' | 'source' | 'not_known' | NutritionColumn>
  & { name: string | null; source_id: string | number | null };

// Corrects a saved row under its own id. Meals and recipes count in this row's serving and show its name,
// so a linked row keeps both and takes the new numbers scaled to the serving it already has.
// When either serving has no weight nothing can be scaled, and the new numbers keep the serving they are for.
function correctFood(db: Database.Database, food: StoredFood, fetched: FetchedFood): StoredFood {
  let next: FetchedFood = fetched;
  if (isLinked(db, food.id)) {
    const stored = servingGrams(food.serving_size, food.serving_unit);
    const offered = servingGrams(fetched.serving_size, fetched.serving_unit);
    const named = food.name && !['Unknown Product', 'Unknown'].includes(food.name);
    next = {
      ...fetched,
      name: named ? food.name : fetched.name,
      brand: food.brand ?? fetched.brand,
    };
    if (stored && offered) {
      const tenth = (value: number) => Math.round(value * stored / offered * 10) / 10;
      next = {
        ...next,
        serving_size: food.serving_size,
        serving_unit: food.serving_unit,
        measures: fetched.measures ?? food.measures,
        calories: tenth(fetched.calories), carbs_g: tenth(fetched.carbs_g), protein_g: tenth(fetched.protein_g),
        fat_g: tenth(fetched.fat_g), fiber_g: tenth(fetched.fiber_g), sugar_g: tenth(fetched.sugar_g),
      };
    }
  }
  db.prepare<FetchedFood & { id: number }>(`
    UPDATE foods SET
      name = COALESCE(@name, name), brand = @brand, serving_size = @serving_size, serving_unit = @serving_unit,
      calories = @calories, carbs_g = @carbs_g, protein_g = @protein_g, fat_g = @fat_g,
      fiber_g = @fiber_g, sugar_g = @sugar_g, not_known = @not_known,
      source = @source, source_id = @source_id, measures = @measures, fetched_at = datetime('now')
    WHERE id = @id
  `).run({
    id: food.id, name: next.name, brand: next.brand, serving_size: next.serving_size, serving_unit: next.serving_unit,
    calories: next.calories, carbs_g: next.carbs_g, protein_g: next.protein_g, fat_g: next.fat_g,
    fiber_g: next.fiber_g, sugar_g: next.sugar_g, not_known: next.not_known,
    source: next.source, source_id: next.source_id, measures: next.measures,
  });
  return db.prepare<[number], StoredFood>('SELECT * FROM foods WHERE id = ?').get(food.id)!;
}

export function saveExternalFood(db: Database.Database, userId: number, input: ExternalFoodInput) {
  return db.transaction(() => {
    const food = {
      ...foodValuesWithDefaults(input),
      name: input.name ?? null,
      source: input.source || 'manual',
      source_id: input.sourceId || null,
      measures: input.measures && input.measures.length > 0 ? JSON.stringify(input.measures) : null,
    };
    if (input.sourceId) {
      const sourceIds = input.source === 'openfoodfacts' ? barcodeForms(String(input.sourceId)) : [input.sourceId];
      const existing = db.prepare<(string | number | null)[], StoredFood>(`
        SELECT * FROM foods WHERE source = ? AND user_id = ? AND source_id IN (${sourceIds.map(() => '?').join(', ')}) ORDER BY id
      `).get(input.source ?? null, userId, ...sourceIds);
      // Rows from before fetched_at were read with the wrong basis or unit, or left blank.
      // The numbers the caller has just picked on screen replace theirs, once.
      if (existing && providerSources.includes(existing.source) && input.calories != null && (!existing.fetched_at || isBlank(existing))) {
        return correctFood(db, existing, food);
      }
      if (existing) return existing;
    }

    const id = insertFood(db, { ...food, user_id: userId }, food.source !== 'manual');
    return readSavedFood(db, userId, id);
  }).immediate();
}

export function findBarcodeFood(db: Database.Database, owner: FoodOwner, barcode: string) {
  // A food the caller typed in from the label comes before a service's row for the same barcode.
  return db.prepare<[string, FoodOwner], StoredFood>(`
    SELECT * FROM foods WHERE barcode = ? AND user_id IS ? ORDER BY source = 'manual' DESC, id
  `).get(barcode, owner);
}

function barcodeValues(candidate: ExternalBarcodeCandidate) {
  const { barcode: _barcode, calories, carbs_g, protein_g, fat_g, fiber_g, sugar_g, measures, ...identity } = candidate;
  return {
    ...identity,
    ...nutritionValues({
      calories, carbsG: carbs_g, proteinG: protein_g, fatG: fat_g, fiberG: fiber_g, sugarG: sugar_g,
    }),
    measures: measures ? JSON.stringify(measures) : null,
  };
}

// A barcode answer in a saved row's shape, for a caller who may not save it.
export function previewBarcodeFood(candidate: ExternalBarcodeCandidate) {
  return { ...barcodeValues(candidate), barcode: candidate.barcode };
}

// Stores one barcode answer that has numbers, correcting the row this barcode already has if it needs it.
export function cacheBarcodeFood(
  db: Database.Database,
  owner: FoodOwner,
  candidate: ExternalBarcodeCandidate,
): StoredFood {
  const { barcode } = candidate;
  const fetched = barcodeValues(candidate);
  return db.transaction(() => {
    const food = findBarcodeFood(db, owner, barcode);
    if (food) return barcodeFoodState(db, food) === 'usable' ? food : correctFood(db, food, fetched);

    const id = insertFood(db, { ...fetched, barcode, user_id: owner }, true);
    return db.prepare<[number | bigint], StoredFood>('SELECT * FROM foods WHERE id = ?').get(id)!;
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
