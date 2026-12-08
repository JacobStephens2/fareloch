// @vitest-environment node
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { getDb, initDb } from './db.js';
import * as foodStorage from './food-storage.js';

beforeAll(() => { initDb(':memory:'); });
afterAll(() => getDb().close());

beforeEach(() => {
  getDb().exec(`
    DELETE FROM meal_logs;
    DELETE FROM recipe_ingredients;
    DELETE FROM recipes;
    DELETE FROM foods;
    DELETE FROM sqlite_sequence WHERE name = 'foods';
    DELETE FROM users;
    INSERT INTO users (id, email, password_hash, first_name)
      VALUES (1, 'ada@example.com', 'hash', 'Ada'),
             (2, 'grace@example.com', 'hash', 'Grace');
  `);
});

it('rolls back custom creation when the saved Food cannot be read back and allows retry', () => {
  const db = getDb();
  const input = {
    name: 'Oats', brand: '', barcode: '', servingSize: 0, servingUnit: '',
    calories: 93.125, carbsG: 12.345, proteinG: 4.567, fatG: 1.234,
  };
  db.exec(`
    CREATE TEMP TRIGGER hide_inserted_food AFTER INSERT ON foods
    BEGIN
      UPDATE foods SET user_id = NULL WHERE id = NEW.id;
    END;
  `);
  try {
    expect(() => foodStorage.createCustomFood(db, 1, input)).toThrow('Could not read back saved Food');
    expect(foodStorage.searchSavedFoods(db, 1, 'Oats')).toEqual([]);
  } finally {
    db.exec('DROP TRIGGER hide_inserted_food');
  }

  const food = foodStorage.createCustomFood(db, 1, input);
  expect(food).toEqual({
    id: expect.any(Number), user_id: 1, name: 'Oats', brand: null, barcode: null,
    serving_size: 1, serving_unit: 'serving', calories: 93.125, carbs_g: 12.345,
    protein_g: 4.567, fat_g: 1.234, fiber_g: 0, sugar_g: 0,
    source: 'manual', source_id: null, measures: null, created_at: expect.any(String),
  });
  expect(foodStorage.searchSavedFoods(db, 1, 'oats')).toEqual([food]);
});

it('reuses external Food only for the exact owner, supplied source, and truthy source ID', () => {
  const db = getDb();
  const input = {
    name: 'Oats', source: 'usda', sourceId: '168878', servingSize: 0,
    calories: 93.125, measures: [{ label: 'cup', gramWeight: 82.5 }],
  };
  const food = foodStorage.saveExternalFood(db, 1, input);
  expect(food).toMatchObject({
    user_id: 1, serving_size: 1, calories: 93.125, source: 'usda', source_id: '168878',
    measures: '[{"label":"cup","gramWeight":82.5}]',
  });
  expect(foodStorage.saveExternalFood(db, 1, { source: 'usda', sourceId: '168878' })).toEqual(food);
  expect(foodStorage.saveExternalFood(db, 2, input).id).not.toBe(food.id);
  expect(foodStorage.saveExternalFood(db, 1, { ...input, source: 'fatsecret' }).id).not.toBe(food.id);

  const defaultSource = { name: 'Oat flour', sourceId: '168878', measures: [] };
  const manual = foodStorage.saveExternalFood(db, 1, defaultSource);
  expect(manual).toMatchObject({ source: 'manual', measures: null });
  expect(foodStorage.saveExternalFood(db, 1, defaultSource).id).not.toBe(manual.id);

  const noSourceId = { ...input, sourceId: '' };
  const withoutId = foodStorage.saveExternalFood(db, 1, noSourceId);
  expect(withoutId.source_id).toBeNull();
  expect(foodStorage.saveExternalFood(db, 1, noSourceId).id).not.toBe(withoutId.id);
});

it('updates only an owned Food with SQLite route IDs and rolls back a failed readback', () => {
  const db = getDb();
  const original = foodStorage.saveExternalFood(db, 1, {
    name: 'Oats', brand: 'Mill', barcode: '007', servingSize: 40, servingUnit: 'g',
    calories: 93.125, proteinG: 6, sugarG: 2, source: 'usda', sourceId: '168878',
  });
  const id = ` 00${original.id} `;
  const edit = { name: '', barcode: '', brand: null, servingSize: 0, servingUnit: '', calories: 0, proteinG: null };
  expect(foodStorage.updateFood(db, 2, id, edit)).toBeUndefined();
  db.exec(`
    CREATE TEMP TRIGGER hide_updated_food AFTER UPDATE OF name ON foods
    BEGIN
      UPDATE foods SET user_id = 2 WHERE id = NEW.id;
    END;
  `);
  try {
    expect(() => foodStorage.updateFood(db, 1, id, edit)).toThrow('Could not read back saved Food');
    expect(foodStorage.searchSavedFoods(db, 1, 'oats')).toEqual([original]);
    expect(foodStorage.searchSavedFoods(db, 2, 'mill')).toEqual([]);
  } finally {
    db.exec('DROP TRIGGER hide_updated_food');
  }

  expect(foodStorage.updateFood(db, 1, id, edit)).toEqual({
    ...original, name: '', barcode: '', serving_size: 0, serving_unit: '', calories: 0,
  });
});

it('deletes owned external Food only after its Meal and Recipe links are removed', () => {
  const db = getDb();
  const food = foodStorage.saveExternalFood(db, 1, { name: 'Oats', source: 'usda', sourceId: '168878' });
  const id = `0${food.id}`;
  expect(foodStorage.deleteFood(db, 2, id)).toBe(false);
  db.prepare(`INSERT INTO meal_logs (user_id, date, meal_type, food_id) VALUES (1, '2026-01-01', 'lunch', ?)`)
    .run(food.id);
  const recipe = db.prepare("INSERT INTO recipes (user_id, name) VALUES (1, 'Porridge')").run();
  db.prepare('INSERT INTO recipe_ingredients (recipe_id, food_id) VALUES (?, ?)').run(recipe.lastInsertRowid, food.id);

  expect(() => foodStorage.deleteFood(db, 1, id)).toThrow('FOREIGN KEY constraint failed');
  db.exec('DELETE FROM meal_logs');
  expect(() => foodStorage.deleteFood(db, 1, id)).toThrow('FOREIGN KEY constraint failed');
  expect(foodStorage.searchSavedFoods(db, 1, 'oats')).toEqual([food]);

  db.exec('DELETE FROM recipe_ingredients');
  expect(foodStorage.deleteFood(db, 1, id)).toBe(true);
  expect(foodStorage.deleteFood(db, 1, id)).toBe(false);
  expect(foodStorage.searchSavedFoods(db, 1, 'oats')).toEqual([]);
});

it('orders saved search by ownership and name, with a 20 Food limit and name or brand matching', () => {
  const db = getDb();
  db.exec(`
    INSERT INTO foods (user_id, name, brand) VALUES
      (2, 'A foreign oat', NULL), (NULL, 'A shared oat', NULL),
      (1, 'B Apple', 'Oat growers'), (1, 'A Oat meal', NULL), (1, 'Unrelated', NULL);
  `);
  const insert = db.prepare('INSERT INTO foods (name) VALUES (?)');
  const shared = Array.from({ length: 20 }, (_, index) => `Shared oat ${String(index + 1).padStart(2, '0')}`);
  for (const name of [...shared].reverse()) insert.run(name);

  expect(foodStorage.searchSavedFoods(db, 1, 'OAT').map(food => food.name)).toEqual([
    'A Oat meal', 'B Apple', 'A shared oat', ...shared.slice(0, 17),
  ]);
});

it('lists My Foods by name within the caller-owned manual collection', () => {
  const db = getDb();
  db.exec(`
    INSERT INTO foods (user_id, name, source) VALUES
      (1, 'Oats', 'manual'), (1, 'Apples', 'manual'), (1, 'Branded oats', 'usda'),
      (2, 'Foreign oats', 'manual'), (NULL, 'Shared oats', 'manual');
  `);
  expect(foodStorage.listMyFoods(db, 1).map(food => food.name)).toEqual(['Apples', 'Oats']);
});

it('lists up to 20 distinct visible Recent Foods in Meal creation order for the caller', () => {
  const db = getDb();
  db.exec(`
    INSERT INTO foods (id, user_id, name) VALUES
      (100, NULL, 'Shared oats'), (101, 2, 'Foreign oats'), (102, 1, 'Other Meal'), (103, 1, 'Newest oats');
    INSERT INTO meal_logs (user_id, date, meal_type, food_id, created_at) VALUES
      (1, '2025-12-31', 'lunch', 100, '2026-01-22'), (1, '2025-12-31', 'lunch', 100, '2026-01-23'),
      (1, '2025-12-31', 'lunch', 103, '2026-01-24'), (1, '2025-12-31', 'lunch', 101, '2026-01-25'),
      (2, '2025-12-31', 'lunch', 102, '2026-01-26');
  `);
  const insert = db.prepare('INSERT INTO foods (user_id, name) VALUES (1, ?)');
  const log = db.prepare(`INSERT INTO meal_logs (user_id, date, meal_type, food_id, created_at)
                          VALUES (1, '2026-06-01', 'lunch', ?, ?)`);
  const older = Array.from({ length: 20 }, (_, index) => `Oats ${String(index + 1).padStart(2, '0')}`);
  for (const name of older) log.run(insert.run(name).lastInsertRowid, `2026-01-${name.slice(-2)}`);

  expect(foodStorage.listRecentFoods(db, 1).map(food => food.name)).toEqual([
    'Newest oats', 'Shared oats', ...older.slice(2).reverse(),
  ]);
});

it('reuses barcode Foods within their exact owner and preserves barcode candidate values', () => {
  const db = getDb();
  const barcode = '012345678905';
  const candidate = {
    name: 'Shared oats', brand: '', barcode, serving_size: 0, serving_unit: '',
    calories: 93.125, carbs_g: 12.345, protein_g: 4.567, fat_g: 1.234, fiber_g: 0, sugar_g: 0,
    source: 'openfoodfacts' as const, source_id: barcode, measures: [],
  };
  expect(foodStorage.findBarcodeFood(db, null, barcode)).toBeUndefined();
  const first = foodStorage.cacheBarcodeFood(db, null, candidate);
  const unowned = foodStorage.findBarcodeFood(db, null, barcode);
  expect(unowned).toEqual({
    ...candidate, id: expect.any(Number), user_id: null, measures: '[]', created_at: expect.any(String),
  });
  expect(first).toEqual({ inserted: true, id: BigInt(unowned!.id) });
  expect(foodStorage.findBarcodeFood(db, 1, barcode)).toBeUndefined();
  expect(foodStorage.cacheBarcodeFood(db, null, { ...candidate, name: 'Later shared oats' }))
    .toEqual({ inserted: false, food: unowned });

  foodStorage.cacheBarcodeFood(db, 1, { ...candidate, name: 'Private oats', measures: undefined });
  const owned = foodStorage.findBarcodeFood(db, 1, barcode);
  expect(owned).toMatchObject({ name: 'Private oats', user_id: 1, measures: null });
  expect(owned?.id).not.toBe(unowned?.id);
  expect(foodStorage.findBarcodeFood(db, 2, barcode)).toBeUndefined();
  expect(foodStorage.findBarcodeFood(db, null, barcode)).toEqual(unowned);
  expect(foodStorage.updateFood(db, 1, unowned!.id, { name: 'Claim oats' })).toBeUndefined();
  expect(foodStorage.deleteFood(db, 1, unowned!.id)).toBe(false);
});

it.each([
  { path: 'custom creation', save: foodStorage.createCustomFood },
  { path: 'external save', save: foodStorage.saveExternalFood },
])('returns the newly inserted row during $path beyond the JavaScript safe integer range', ({ save }) => {
  const db = getDb();
  db.exec("INSERT INTO foods (id, user_id, name) VALUES (9007199254740992, 1, 'Earlier food')");

  const saved = save(db, 1, { name: 'New food' });
  expect(saved.name).toBe('New food');
  expect(foodStorage.searchSavedFoods(db, 1, 'New food')).toEqual([saved]);
});
