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
    not_known: null, fetched_at: null,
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
    not_known: null, fetched_at: expect.any(String),
  });
  expect(first).toEqual(unowned);
  expect(foodStorage.findBarcodeFood(db, 1, barcode)).toBeUndefined();
  expect(foodStorage.cacheBarcodeFood(db, null, { ...candidate, name: 'Later shared oats' }))
    .toEqual(unowned);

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

it('stores an unknown number as unknown rather than as a known 0', () => {
  const db = getDb();
  const saved = foodStorage.saveExternalFood(db, 1, {
    name: 'Bar', source: 'openfoodfacts', sourceId: '1', calories: 200, carbsG: 0, proteinG: 10, fatG: null, fiberG: null,
  });
  expect(saved).toMatchObject({ calories: 200, carbs_g: 0, fat_g: 0, not_known: 'fat_g,fiber_g' });
  expect(foodStorage.barcodeFoodState(db, saved)).toBe('usable');
});

it('a number the owner fills in is known from then on', () => {
  const db = getDb();
  const saved = foodStorage.saveExternalFood(db, 1, {
    name: 'Crackers', servingSize: 30, servingUnit: 'g', calories: 130, carbsG: null, proteinG: 3, fatG: null,
    source: 'openfoodfacts', sourceId: '99',
  });
  expect(foodStorage.updateFood(db, 1, saved.id, { fatG: 0 })?.not_known?.split(',')).not.toContain('fat_g');
  expect(foodStorage.updateFood(db, 1, saved.id, { name: 'Thin crackers' })?.not_known?.split(',')).toContain('carbs_g');
});

it('corrects a row saved with the old mapping when its food is picked again, once, in the serving a recipe counts in', () => {
  const db = getDb();
  db.exec(`
    INSERT INTO foods (id, user_id, name, serving_size, serving_unit, calories, carbs_g, protein_g, fat_g, source, source_id)
      VALUES (50, 1, 'My rolls', 100, 'g', 987, 40, 10, 5, 'usda', '9'),
             (51, 1, 'Cola', 100, 'g', 0, 0, 0, 0, 'openfoodfacts', '012345678905');
    INSERT INTO recipes (id, user_id, name) VALUES (1, 1, 'Dinner');
    INSERT INTO recipe_ingredients (recipe_id, food_id, servings) VALUES (1, 50, 1.5);
  `);
  const rolls = { name: 'Rolls, dinner', source: 'usda', sourceId: '9', servingSize: 50, servingUnit: 'g', calories: 118, carbsG: 20, proteinG: 5, fatG: 2.5 };
  expect(foodStorage.saveExternalFood(db, 1, rolls)).toMatchObject({
    id: 50, name: 'My rolls', serving_size: 100, calories: 236, carbs_g: 40, protein_g: 10, fat_g: 5,
  });
  expect(foodStorage.saveExternalFood(db, 1, { ...rolls, calories: 1 })).toMatchObject({ id: 50, calories: 236 });

  // An unused row takes the whole new answer, and a barcode matches however it is padded.
  const cola = { name: 'Cola', brand: 'Fizz', source: 'openfoodfacts', sourceId: '0012345678905', servingSize: 355, servingUnit: 'ml', calories: 140, carbsG: 39 };
  expect(foodStorage.saveExternalFood(db, 1, cola)).toMatchObject({ id: 51, brand: 'Fizz', serving_size: 355, serving_unit: 'ml', calories: 140 });
});

it('keeps the zeros of an old row for a food that holds nothing', () => {
  const db = getDb();
  const add = db.prepare(`INSERT INTO foods (user_id, name, barcode, serving_size, serving_unit, calories, source, source_id)
    VALUES (1, ?, ?, 100, 'g', 0, 'openfoodfacts', ?)`);
  const state = (name: string, code: string) => {
    add.run(name, code, code);
    return foodStorage.barcodeFoodState(db, foodStorage.findBarcodeFood(db, 1, code)!);
  };
  expect(state('Spring Water', '1')).toBe('usable');
  expect(state('Oat drink', '2')).toBe('unusable');
});

it('judges cached barcode rows by what their numbers can be', () => {
  const db = getDb();
  const state = (values: string) => {
    const { lastInsertRowid } = db.prepare(`
      INSERT INTO foods (name, serving_size, serving_unit, calories, carbs_g, protein_g, fat_g, source, fetched_at) VALUES ('Row', ${values})
    `).run();
    return foodStorage.barcodeFoodState(db, foodStorage.searchSavedFoods(db, 1, 'Row').find(food => food.id === Number(lastInsertRowid))!);
  };
  expect(state("30, 'g', 0, 0, 0, 0, 'openfoodfacts', NULL")).toBe('unusable');
  expect(state("30, 'g', 0, 0, 0, 0, 'openfoodfacts', datetime('now')")).toBe('usable');
  expect(state("1, 'serving', 0, 0, 0, 0, 'manual', NULL")).toBe('usable');
  expect(state("30, 'g', 480, 60, 13, 7, 'openfoodfacts', NULL")).toBe('doubtful');
  expect(state("50, 'g', 190, 30, 6.5, 3.5, 'openfoodfacts', NULL")).toBe('usable');
});

it('finds the caller’s own label entry before a service row with the same barcode', () => {
  const db = getDb();
  db.exec("INSERT INTO foods (user_id, name, barcode, source) VALUES (1, 'Blank', '777', 'openfoodfacts')");
  const typed = foodStorage.createCustomFood(db, 1, { name: 'From the label', barcode: '777', calories: 120 });
  expect(foodStorage.findBarcodeFood(db, 1, '777')).toEqual(typed);
});

it('never replaces numbers the owner entered or changed when the food is picked or scanned again', () => {
  const db = getDb();
  db.exec(`
    INSERT INTO foods (id, user_id, name, barcode, serving_size, serving_unit, calories, carbs_g, protein_g, fat_g, source, source_id)
      VALUES (60, 1, 'Oats', '606', 40, 'g', 375, 67, 12, 7, 'openfoodfacts', '606');
  `);
  foodStorage.updateFood(db, 1, 60, { calories: 155 });
  const found = { name: 'Provider oats', source: 'openfoodfacts', sourceId: '606', servingSize: 40, servingUnit: 'g', calories: 150, carbsG: 27, proteinG: 5, fatG: 3 };
  expect(foodStorage.saveExternalFood(db, 1, found)).toMatchObject({ id: 60, name: 'Oats', calories: 155, carbs_g: 67 });
  expect(foodStorage.barcodeFoodState(db, foodStorage.findBarcodeFood(db, 1, '606')!)).toBe('usable');

  const typed = foodStorage.saveExternalFood(db, 1, { name: 'Typed', source: 'manual', sourceId: 'm1', calories: 100 });
  expect(foodStorage.saveExternalFood(db, 1, { name: 'Again', source: 'manual', sourceId: 'm1', calories: 999 })).toEqual(typed);
});

it('looks an old row with macros but 0 kcal up again, unless a sweetener explains the 0', () => {
  const db = getDb();
  const state = (values: string) => {
    db.exec(`INSERT OR REPLACE INTO foods (id, name, barcode, serving_size, serving_unit, calories, carbs_g, protein_g, fat_g, source)
      VALUES (61, 'Row', '61', ${values})`);
    return foodStorage.barcodeFoodState(db, foodStorage.findBarcodeFood(db, null, '61')!);
  };
  expect(state("40, 'g', 0, 27, 5, 3, 'openfoodfacts'")).toBe('unusable');
  expect(state("4, 'g', 0, 4, 0, 0, 'openfoodfacts'")).toBe('usable');
  expect(state("1, 'serving', 0, 27, 5, 3, 'manual'")).toBe('usable');
  expect(state("30, 'GRM', 1210, 208, 44, 22, 'usda'")).toBe('doubtful');
});

it('scales a linked row under the unit names USDA used, and keeps the new serving when there is no weight to scale by', () => {
  const db = getDb();
  db.exec(`
    INSERT INTO foods (id, user_id, name, serving_size, serving_unit, calories, source, source_id)
      VALUES (70, 1, 'Oats', 40, 'GRM', 375, 'usda', '70'), (71, 1, 'Cola', 33, 'cl', 0, 'openfoodfacts', '71');
    INSERT INTO recipes (id, user_id, name) VALUES (1, 1, 'Dinner');
    INSERT INTO recipe_ingredients (recipe_id, food_id, servings) VALUES (1, 70, 1), (1, 71, 1);
  `);
  const per100 = { name: 'Found', servingSize: 100, servingUnit: 'g', calories: 380 };
  expect(foodStorage.saveExternalFood(db, 1, { ...per100, source: 'usda', sourceId: '70' }))
    .toMatchObject({ id: 70, name: 'Oats', serving_size: 40, serving_unit: 'GRM', calories: 152 });
  expect(foodStorage.saveExternalFood(db, 1, { ...per100, source: 'openfoodfacts', sourceId: '71' }))
    .toMatchObject({ id: 71, name: 'Cola', serving_size: 100, serving_unit: 'g', calories: 380 });
});
