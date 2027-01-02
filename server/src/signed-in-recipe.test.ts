// @vitest-environment node
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { getDb, initDb } from './db.js';
import { logMeal, mealsForDate } from './meal-log.js';
import { listRecipes, getRecipeDetail, createRecipe, updateRecipe, copyRecipe, deleteRecipe } from './signed-in-recipe.js';
import { rejectSecondIngredient, storedRecipes } from '../test/recipe-mutation-fixture.js';

beforeAll(() => { initDb(':memory:'); });
afterAll(() => getDb().close());

beforeEach(() => {
  getDb().exec(`
    DROP TRIGGER IF EXISTS reject_second_ingredient;
    DELETE FROM meal_logs;
    DELETE FROM recipe_ingredients;
    DELETE FROM recipes;
    DELETE FROM foods;
    DELETE FROM users;
    INSERT INTO users (id, email, password_hash, first_name)
      VALUES (1, 'recipe@example.com', 'hash', 'Recipe'),
             (2, 'other@example.com', 'hash', 'Other');
    INSERT INTO foods (id, user_id, name) VALUES (10, 1, 'Oats');
    INSERT INTO recipes (id, user_id, name, total_servings, serving_unit,
                         manual_calories, manual_carbs_g, manual_protein_g, manual_fat_g)
      VALUES (20, 1, 'Original', 4, 'bowl', 0, 12, 8, 3);
    INSERT INTO recipe_ingredients (id, recipe_id, food_id, servings, qty, unit_label)
      VALUES (30, 20, 10, 0, 0, ''), (31, 20, 10, 2.5, NULL, NULL);
  `);
});

function recipe(id: number | bigint) {
  return getDb().prepare('SELECT * FROM recipes WHERE id = ?').get(id);
}

function ingredients(recipeId: number | bigint) {
  return getDb().prepare('SELECT * FROM recipe_ingredients WHERE recipe_id = ? ORDER BY id').all(recipeId);
}

function seedLegacyRecipe() {
  const db = getDb();
  db.pragma('foreign_keys = OFF');
  try {
    db.exec(`
      UPDATE foods SET brand = 'Mill', serving_size = 40, serving_unit = 'g',
        calories = 80.32, carbs_g = 13.24, protein_g = 4.46, fat_g = 1.29, measures = '[{"label":"cup"}]'
        WHERE id = 10;
      INSERT INTO foods (id, user_id, name, calories, carbs_g, protein_g, fat_g)
        VALUES (11, NULL, 'Pantry oats', 20.3, 2.04, 1.17, 0.49),
               (12, 2, 'Other oats', 999, 100, 100, 100);
      INSERT INTO recipes (id, user_id, name, total_servings)
        VALUES (21, 2, 'Foreign', 1), (22, 1, 'Avena', 3);
      INSERT INTO recipe_ingredients (id, recipe_id, food_id, servings, qty, unit_label)
        VALUES (32, 22, 10, 1.5, 60, 'g'), (33, 22, 10, 0.5, NULL, NULL),
               (34, 22, 11, 1, NULL, NULL), (35, 22, 12, 1, NULL, NULL), (36, 22, 999, 1, NULL, NULL);
    `);
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

it('lists caller-owned Recipes by name with visible occurrence counts and Display rounding', () => {
  seedLegacyRecipe();
  expect(listRecipes(getDb(), 1)).toEqual([
    expect.objectContaining({
      id: 22, name: 'Avena', total_servings: 3, ingredientCount: 3,
      perServing: { calories: 60, carbsG: 9.5, proteinG: 3.4, fatG: 1 },
    }),
    expect.objectContaining({
      id: 20, name: 'Original', manual_calories: 0, ingredientCount: 0,
      perServing: { calories: 0, carbsG: 3, proteinG: 2, fatG: 0.8 },
    }),
  ]);
});

it('returns visible editor occurrences even for Recipes with Manual macros', () => {
  seedLegacyRecipe();
  const db = getDb();
  const detail = getRecipeDetail(db, 1, '022');
  expect(detail?.recipe).toMatchObject({ id: 22, name: 'Avena', user_id: 1 });
  expect(detail?.ingredients.map(({ id }) => id).sort((a, b) => a - b)).toEqual([32, 33, 34]);
  expect(detail?.ingredients.find(({ id }) => id === 32)).toEqual({
    id: 32, servings: 1.5, food_id: 10, qty: 60, unit_label: 'g',
    name: 'Oats', brand: 'Mill', serving_size: 40, serving_unit: 'g', not_known: null,
    calories: 80.32, carbs_g: 13.24, protein_g: 4.46, fat_g: 1.29, measures: '[{"label":"cup"}]',
  });
  expect(getRecipeDetail(db, 1, 20)?.ingredients.map(({ id }) => id).sort((a, b) => a - b)).toEqual([30, 31]);
});

it.each(['21', '999999', '0x16'])('returns no detail for a foreign or missing Recipe identity (%s)', id => {
  seedLegacyRecipe();
  expect(getRecipeDetail(getDb(), 1, id)).toBeNull();
});

it('uses the same visible ingredient nutrition for the list and a scaled Meal', () => {
  seedLegacyRecipe();
  const db = getDb();
  expect(listRecipes(db, 1).find(recipe => recipe.id === 22)?.perServing).toEqual({
    calories: 60, carbsG: 9.5, proteinG: 3.4, fatG: 1,
  });
  expect(logMeal(db, 1, {
    date: '2026-11-23', mealType: 'lunch', recipeId: '022', servings: 2,
  })).toMatchObject({
    recipe_id: 22, recipe_name: 'Avena', calories: 120.6, carbs_g: 19, protein_g: 6.7, fat_g: 2,
  });
});

it('rejects a missing Recipe link without committing a Meal', () => {
  const db = getDb();
  const date = '2026-11-23';
  const original = logMeal(db, 1, { date, mealType: 'breakfast', calories: 110 });
  expect(() => logMeal(db, 1, {
    date, mealType: 'lunch', recipeId: 999999, calories: 220,
  })).toThrow(expect.objectContaining({ code: 'SQLITE_CONSTRAINT_FOREIGNKEY' }));
  expect(mealsForDate(db, 1, date)).toEqual([original]);
});

it('preserves a Recipe and its occurrences when a Meal still links to it', () => {
  const db = getDb();
  const detail = getRecipeDetail(db, 1, 20);
  const date = '2026-11-23';
  const meal = logMeal(db, 1, { date, mealType: 'lunch', recipeId: 20 });
  expect(() => deleteRecipe(db, 1, 20)).toThrow(expect.objectContaining({ code: 'SQLITE_CONSTRAINT_FOREIGNKEY' }));
  expect(getRecipeDetail(db, 1, 20)).toEqual(detail);
  expect(mealsForDate(db, 1, date)).toEqual([meal]);
});

it('creates metadata and ingredient occurrences with truthy and nullish defaults', () => {
  const result = createRecipe(getDb(), 1, {
    name: 'Breakfast', totalServings: 0, servingUnit: '',
    manualCalories: 0, manualCarbsG: 0, manualProteinG: null,
    ingredients: [
      { foodId: 10, servings: 2, qty: 0, unitLabel: '' },
      ...[undefined, null, 0, false, ''].map(servings => ({ foodId: 10, servings })),
    ],
  });
  expect(result).toEqual({ id: expect.any(Number), name: 'Breakfast', totalServings: 1 });
  expect(recipe(result.id)).toMatchObject({
    user_id: 1, name: 'Breakfast', total_servings: 1, serving_unit: 'serving',
    manual_calories: 0, manual_carbs_g: 0, manual_protein_g: null, manual_fat_g: null,
  });
  expect(ingredients(result.id)).toEqual([
    expect.objectContaining({ food_id: 10, servings: 2, qty: 0, unit_label: '' }),
    ...Array.from({ length: 5 }, () => expect.objectContaining({
      food_id: 10, servings: 1, qty: null, unit_label: null,
    })),
  ]);
});

it('rolls back all creation writes when the second ingredient insert fails', () => {
  const before = storedRecipes(getDb());
  rejectSecondIngredient(getDb());
  expect(() => createRecipe(getDb(), 1, {
    name: 'Rejected', ingredients: [{ foodId: 10 }, { foodId: 10 }],
  })).toThrow('second ingredient rejected');
  expect(getDb().inTransaction).toBe(false);
  expect(storedRecipes(getDb())).toEqual(before);
});

it('updates metadata and replaces available ingredient occurrences with create/update defaults', () => {
  const db = getDb();
  expect(updateRecipe(db, 1, '20', {
    name: 'Changed', totalServings: 0, servingUnit: '',
    manualCalories: 0, manualCarbsG: 0, manualProteinG: 0, manualFatG: 0,
    ingredients: [
      { foodId: 10, servings: 0, qty: 0, unitLabel: '' },
      { foodId: 999, servings: 9 },
      { foodId: 10, servings: 3, qty: null },
    ],
  })).toEqual({ saved: true });
  const detail = getRecipeDetail(db, 1, 20);
  expect(detail?.recipe).toMatchObject({
    name: 'Changed', total_servings: 0, serving_unit: '',
    manual_calories: 0, manual_carbs_g: 0, manual_protein_g: 0, manual_fat_g: 0,
  });
  expect(detail?.ingredients).toEqual([
    expect.objectContaining({ food_id: 10, servings: 1, qty: 0, unit_label: '' }),
    expect.objectContaining({ food_id: 10, servings: 3, qty: null, unit_label: null }),
  ]);
  expect(detail?.ingredients.map(row => row.id)).not.toEqual([30, 31]);
});

it.each([{}, { name: null, totalServings: null, servingUnit: null }])(
  'preserves omitted/null metadata and clears omitted Manual macros for %j', input => {
    const beforeIngredients = ingredients(20);
    expect(updateRecipe(getDb(), 1, 20, input)).toEqual({ saved: true });
    expect(recipe(20)).toMatchObject({
      name: 'Original', total_servings: 4, serving_unit: 'bowl',
      manual_calories: null, manual_carbs_g: null, manual_protein_g: null, manual_fat_g: null,
    });
    expect(ingredients(20)).toEqual(beforeIngredients);
  },
);

it.each([null, false, 'not an array', {}])('keeps ingredient identities for non-array input %j', input => {
  const before = ingredients(20);
  updateRecipe(getDb(), 1, 20, { ingredients: input });
  expect(ingredients(20)).toEqual(before);
});

it('clears an empty ingredient array and explicitly null Manual macros', () => {
  updateRecipe(getDb(), 1, 20, {
    ingredients: [], manualCalories: null, manualCarbsG: null, manualProteinG: null, manualFatG: null,
  });
  expect(ingredients(20)).toEqual([]);
  expect(recipe(20)).toMatchObject({
    manual_calories: null, manual_carbs_g: null, manual_protein_g: null, manual_fat_g: null,
  });
});

it('rolls back metadata and original ingredient identities when the second replacement insert fails', () => {
  const before = storedRecipes(getDb());
  rejectSecondIngredient(getDb());
  expect(() => updateRecipe(getDb(), 1, 20, {
    name: 'Rejected', totalServings: 9, servingUnit: 'cup', manualCalories: 99,
    ingredients: [{ foodId: 10 }, { foodId: 10 }],
  })).toThrow('second ingredient rejected');
  expect(getDb().inTransaction).toBe(false);
  expect(storedRecipes(getDb())).toEqual(before);
});

it.each([
  {},
  { totalServings: null, servingUnit: null, ingredients: null },
  { ingredients: 'not an array' },
  { ingredients: [] },
])('creates without ingredients and uses missing/null defaults for %j', input => {
  const result = createRecipe(getDb(), 1, { name: 'Plain', ...input });
  expect(result).toEqual({ id: expect.any(Number), name: 'Plain', totalServings: 1 });
  expect(recipe(result.id)).toMatchObject({
    total_servings: 1, serving_unit: 'serving',
    manual_calories: null, manual_carbs_g: null, manual_protein_g: null, manual_fat_g: null,
  });
  expect(ingredients(result.id)).toEqual([]);
});

it('preserves supplied creation metadata, Manual macros and ingredient values', () => {
  const result = createRecipe(getDb(), 1, {
    name: 'Lunch', totalServings: 4, servingUnit: 'bowl',
    manualCalories: 500, manualCarbsG: 60, manualProteinG: 30, manualFatG: 15,
    ingredients: [{ foodId: 10, servings: 2.5, qty: 100, unitLabel: 'g' }],
  });
  expect(result).toEqual({ id: expect.any(Number), name: 'Lunch', totalServings: 4 });
  expect(recipe(result.id)).toMatchObject({
    user_id: 1, name: 'Lunch', total_servings: 4, serving_unit: 'bowl',
    manual_calories: 500, manual_carbs_g: 60, manual_protein_g: 30, manual_fat_g: 15,
  });
  expect(ingredients(result.id)).toEqual([
    expect.objectContaining({ food_id: 10, servings: 2.5, qty: 100, unit_label: 'g' }),
  ]);
});

it('creates a Recipe with its available ingredients when a Food is missing', () => {
  const db = getDb();
  const { id } = createRecipe(db, 1, {
    name: 'Lunch', ingredients: [{ foodId: 999 }, { foodId: 10, servings: 2.5, qty: 100, unitLabel: 'g' }],
  });

  expect(getRecipeDetail(db, 1, id)?.ingredients).toEqual([
    expect.objectContaining({ food_id: 10, servings: 2.5, qty: 100, unit_label: 'g' }),
  ]);
});

it('duplicates stored metadata and occurrences exactly with fresh identities and legacy zero servings', () => {
  const source = { recipe: recipe(20), ingredients: ingredients(20) };
  const result = copyRecipe(getDb(), 1, '20');
  expect(result).toEqual({ id: expect.any(Number) });
  expect(result!.id).not.toBe(20);
  expect(recipe(result!.id)).toMatchObject({
    user_id: 1, name: 'Original (Copy)', total_servings: 4, serving_unit: 'bowl',
    manual_calories: 0, manual_carbs_g: 12, manual_protein_g: 8, manual_fat_g: 3,
  });
  const copied = ingredients(result!.id) as { id: number; recipe_id: number; food_id: number; servings: number; qty: number | null; unit_label: string | null }[];
  expect(copied.map(({ id, ...values }) => values)).toEqual([
    { recipe_id: result!.id, food_id: 10, servings: 0, qty: 0, unit_label: '' },
    { recipe_id: result!.id, food_id: 10, servings: 2.5, qty: null, unit_label: null },
  ]);
  expect(new Set(copied.map(row => row.id)).size).toBe(2);
  expect(copied.every(row => row.id !== 30 && row.id !== 31)).toBe(true);
  expect({ recipe: recipe(20), ingredients: ingredients(20) }).toEqual(source);
});

it('duplicates the available ingredient occurrences of a legacy Recipe', () => {
  seedLegacyRecipe();
  const db = getDb();
  db.pragma('reverse_unordered_selects = ON');
  try {
    const copy = copyRecipe(db, 1, 22);

    expect(copy).toEqual({ id: expect.any(Number) });
    expect(getRecipeDetail(db, 1, copy!.id)?.ingredients).toEqual([
      expect.objectContaining({ food_id: 10, servings: 1.5, qty: 60, unit_label: 'g' }),
      expect.objectContaining({ food_id: 10, servings: 0.5 }),
      expect.objectContaining({ food_id: 11, servings: 1 }),
    ]);
  } finally {
    db.pragma('reverse_unordered_selects = OFF');
  }
});

it('duplicates an ingredient whose stored Food ID exceeds JavaScript integer precision', () => {
  const db = getDb();
  const foodId = 9_007_199_254_740_993n;
  db.exec("INSERT INTO recipes (id, user_id, name) VALUES (21, 1, 'Pantry')");
  db.prepare("INSERT INTO foods (id, user_id, name) VALUES (?, 1, 'Pantry oats')").run(foodId);
  db.prepare('INSERT INTO recipe_ingredients (recipe_id, food_id, servings) VALUES (21, ?, 2)').run(foodId);

  const copy = copyRecipe(db, 1, 21);
  expect(getRecipeDetail(db, 1, copy!.id)?.ingredients).toEqual([
    expect.objectContaining({ name: 'Pantry oats', servings: 2 }),
  ]);
});

it('rolls back all duplication writes when the second copied ingredient insert fails', () => {
  const before = storedRecipes(getDb());
  rejectSecondIngredient(getDb());
  expect(() => copyRecipe(getDb(), 1, 20)).toThrow('second ingredient rejected');
  expect(getDb().inTransaction).toBe(false);
  expect(storedRecipes(getDb())).toEqual(before);
});

it.each([
  { userId: 2, id: '20' },
  { userId: 1, id: '999999' },
  { userId: 1, id: '20suffix' },
])('treats missing and other-user identities as not found without writes: %j', ({ userId, id }) => {
  const before = storedRecipes(getDb());
  expect(updateRecipe(getDb(), userId, id, { name: 'Forbidden', ingredients: [] })).toEqual({ saved: false });
  expect(copyRecipe(getDb(), userId, id)).toBeNull();
  expect(storedRecipes(getDb())).toEqual(before);
});

it('names the numbers an old blank ingredient lacks, and not those of water or of a food typed in as 0', () => {
  const db = getDb();
  const add = db.prepare(`INSERT INTO foods (id, user_id, name, serving_size, serving_unit, calories, carbs_g, protein_g, fat_g, source, fetched_at)
    VALUES (?, 1, ?, 40, 'g', 0, ?, ?, 0, ?, ?)`);
  const ids = [101, 102, 103, 104, 105];
  ([
    ['Oat drink', 0, 0, 'openfoodfacts', null], ['Oats', 27, 5, 'usda', null], ['Water', 0, 0, 'usda', null],
    ['My broth', 0, 0, 'manual', null], ['Known zero', 0, 0, 'usda', '2026-12-31 00:00:00'],
  ] as const).forEach((row, index) => add.run(ids[index], ...row));
  const { id } = createRecipe(db, 1, { name: 'Old bowl', ingredients: ids.map(foodId => ({ foodId, servings: 1 })) });
  const ingredients = getRecipeDetail(db, 1, id)!.ingredients;
  expect(ingredients.map(ingredient => ingredient.not_known)).toEqual(['calories,carbs_g,protein_g,fat_g', 'calories', null, null, null]);
  expect(ingredients[0]).not.toHaveProperty('source');

  createRecipe(db, 1, { name: 'Zeros', ingredients: [{ foodId: 103 }, { foodId: 104 }] });
  createRecipe(db, 1, { name: 'By hand', manualCalories: 200, ingredients: [{ foodId: 101 }] });
  db.prepare("UPDATE foods SET not_known = 'fiber_g' WHERE id = 104").run();
  const flags = () => Object.fromEntries(listRecipes(db, 1).map(({ name, ...recipe }) => [name, 'ingredientsNotKnown' in recipe]));
  expect(flags()).toMatchObject({ 'Old bowl': true, Zeros: false, 'By hand': false });
  db.prepare("UPDATE foods SET not_known = 'fat_g' WHERE id = 104").run();
  expect(flags()).toMatchObject({ Zeros: true });
  expect(copyRecipe(db, 1, id, true)).toMatchObject({ summary: { ingredientsNotKnown: true } });
});
