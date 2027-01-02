import type Database from 'better-sqlite3';
import { findVisibleFoodId, foodVisibleToCaller, notKnownColumns, unknownMacros, type SavedNumbers } from './food-storage.js';
import { recipePerServing, roundMacros, type Macros, type RecipeRow } from './nutrition.js';

type RecipeId = string | number | bigint;

interface RecipeInput {
  name?: string | null;
  totalServings?: number | null;
  servingUnit?: string | null;
  manualCalories?: number | null;
  manualCarbsG?: number | null;
  manualProteinG?: number | null;
  manualFatG?: number | null;
  ingredients?: unknown;
}

interface RecipeValues extends RecipeRow {
  user_id: number;
  name: string;
  total_servings: number;
  serving_unit: string;
}

interface StoredRecipe extends RecipeValues {
  id: number;
  created_at: string | null;
}

interface IngredientValues {
  food_id: number;
  servings: number;
  qty: number | null;
  unit_label: string | null;
}

interface EditorIngredient extends IngredientValues {
  id: number;
  name: string;
  brand: string | null;
  serving_size: number;
  serving_unit: string;
  calories: number;
  carbs_g: number;
  protein_g: number;
  fat_g: number;
  measures: string | null;
  not_known: string | null;
}

const visibleRecipeIngredients = `
  FROM recipe_ingredients ri
  JOIN foods f ON ri.food_id = f.id AND ${foodVisibleToCaller('f')}
  WHERE ri.recipe_id = ?
`;

function findOwnedRecipe(db: Database.Database, userId: number, id: RecipeId) {
  return db.prepare<[RecipeId, number], StoredRecipe>('SELECT * FROM recipes WHERE id = ? AND user_id = ?').get(id, userId);
}

// What tells a known 0 from a missing number.
const gapColumns = 'f.name, f.serving_size, f.serving_unit, f.fiber_g, f.sugar_g, f.source, f.not_known, f.fetched_at';

function perServingNutrition(db: Database.Database, userId: number, recipe: StoredRecipe) {
  const rows = recipe.manual_calories != null ? [] : db.prepare<[number, number], SavedNumbers & { servings: number }>(`
    SELECT ri.servings, f.calories, f.carbs_g, f.protein_g, f.fat_g, ${gapColumns}
    ${visibleRecipeIngredients}
  `).all(userId, recipe.id);
  const ingredients = rows.map(({ servings, ...food }) => ({ food, servings }));
  return {
    nutritionIngredientCount: ingredients.length,
    notKnown: [...new Set(ingredients.flatMap(({ food }) => unknownMacros(food)))],
    perServing: recipePerServing(recipe, ingredients),
  };
}

function recipeSummary(db: Database.Database, userId: number, recipe: StoredRecipe) {
  const { nutritionIngredientCount, notKnown, perServing } = perServingNutrition(db, userId, recipe);
  return {
    ...recipe,
    ingredientCount: nutritionIngredientCount,
    perServing: roundMacros(perServing, 'display'),
    // Sent only when true, so its absence means the same from an older server.
    ...(notKnown.length ? { ingredientsNotKnown: true } : {}),
  };
}

function recipeWriteSummary(db: Database.Database, userId: number, id: RecipeId, includeSummary: boolean) {
  if (!includeSummary) return {};
  const recipe = findOwnedRecipe(db, userId, id);
  return { summary: recipe ? recipeSummary(db, userId, recipe) : null };
}

export function listRecipes(db: Database.Database, userId: number) {
  const recipes = db.prepare<[number], StoredRecipe>('SELECT * FROM recipes WHERE user_id = ? ORDER BY name').all(userId);
  return recipes.map(recipe => recipeSummary(db, userId, recipe));
}

export function getRecipeDetail(db: Database.Database, userId: number, id: RecipeId) {
  const recipe = findOwnedRecipe(db, userId, id);
  if (!recipe) return null;

  const rows = db.prepare<[number, number], EditorIngredient & { fiber_g: number; sugar_g: number; source: string; fetched_at: string | null }>(`
    SELECT ri.id, ri.servings, ri.food_id, ri.qty, ri.unit_label,
           f.name, f.brand, f.serving_size, f.serving_unit,
           f.calories, f.carbs_g, f.protein_g, f.fat_g, f.measures, f.not_known,
           f.fiber_g, f.sugar_g, f.source, f.fetched_at
    ${visibleRecipeIngredients}
    ORDER BY ri.id
  `).all(userId, recipe.id);
  const ingredients = rows.map((row): EditorIngredient => {
    const { fiber_g: _fiber, sugar_g: _sugar, source: _source, fetched_at: _fetched, ...ingredient } = row;
    return { ...ingredient, not_known: notKnownColumns(row) };
  });
  return { recipe, ingredients };
}

export function recipeIdForMealLink(db: Database.Database, userId: number, recipeId: RecipeId | null | undefined): number | null {
  if (recipeId == null || recipeId === '') return null;
  const id = Number(recipeId);
  const recipe = db.prepare<[number, number], { owned: number }>(
    'SELECT user_id = ? AS owned FROM recipes WHERE id = ?',
  ).get(userId, id);
  // Clear foreign links and leave missing identities for the foreign key to reject.
  return !recipe || recipe.owned ? id : null;
}

export function resolveRecipeForMeal(
  db: Database.Database,
  userId: number,
  recipeId: RecipeId | null | undefined,
): { recipeId: number | null; perServing: Macros | null; notKnown: (keyof Macros)[] } {
  if (!recipeId) return { recipeId: null, perServing: null, notKnown: [] };

  // Look up the supplied value as-is before the numeric link fallback.
  const recipe = findOwnedRecipe(db, userId, recipeId);
  if (recipe) {
    const { perServing, notKnown } = perServingNutrition(db, userId, recipe);
    return { recipeId: Number(recipeId), perServing, notKnown };
  }
  return { recipeId: recipeIdForMealLink(db, userId, recipeId), perServing: null, notKnown: [] };
}

function insertRecipe(db: Database.Database, recipe: RecipeValues) {
  return db.prepare(`
    INSERT INTO recipes (user_id, name, total_servings, serving_unit,
                         manual_calories, manual_carbs_g, manual_protein_g, manual_fat_g)
    VALUES (@user_id, @name, @total_servings, @serving_unit,
            @manual_calories, @manual_carbs_g, @manual_protein_g, @manual_fat_g)
  `).run(recipe).lastInsertRowid;
}

function ingredientValues(db: Database.Database, userId: number, ingredients: unknown): IngredientValues[] {
  if (!Array.isArray(ingredients)) return [];
  const values: IngredientValues[] = [];
  for (const ingredient of ingredients) {
    const foodId = findVisibleFoodId(db, ingredient.foodId, userId);
    if (foodId == null) continue;
    values.push({
      food_id: foodId,
      servings: ingredient.servings || 1,
      qty: ingredient.qty ?? null,
      unit_label: ingredient.unitLabel ?? null,
    });
  }
  return values;
}

function insertIngredients(db: Database.Database, recipeId: number | bigint, ingredients: IngredientValues[]) {
  const insert = db.prepare(`
    INSERT INTO recipe_ingredients (recipe_id, food_id, servings, qty, unit_label)
    VALUES (?, ?, ?, ?, ?)
  `);
  for (const ingredient of ingredients) {
    insert.run(recipeId, ingredient.food_id, ingredient.servings, ingredient.qty, ingredient.unit_label);
  }
}

export function createRecipe(db: Database.Database, userId: number, input: RecipeInput & { name: string }, includeSummary = false) {
  return db.transaction(() => {
    const totalServings = input.totalServings || 1;
    const id = insertRecipe(db, {
      user_id: userId,
      name: input.name,
      total_servings: totalServings,
      serving_unit: input.servingUnit || 'serving',
      manual_calories: input.manualCalories ?? null,
      manual_carbs_g: input.manualCarbsG ?? null,
      manual_protein_g: input.manualProteinG ?? null,
      manual_fat_g: input.manualFatG ?? null,
    });
    insertIngredients(db, id, ingredientValues(db, userId, input.ingredients));
    return { id, name: input.name, totalServings, ...recipeWriteSummary(db, userId, id, includeSummary) };
  })();
}

export function updateRecipe(db: Database.Database, userId: number, recipeId: RecipeId, input: RecipeInput, includeSummary = false) {
  return db.transaction(() => {
    const recipe = findOwnedRecipe(db, userId, recipeId);
    if (!recipe) return { saved: false as const };

    db.prepare(`
      UPDATE recipes SET
        name = COALESCE(?, name),
        total_servings = COALESCE(?, total_servings),
        serving_unit = COALESCE(?, serving_unit),
        manual_calories = ?, manual_carbs_g = ?, manual_protein_g = ?, manual_fat_g = ?
      WHERE id = ?
    `).run(
      input.name, input.totalServings, input.servingUnit,
      input.manualCalories ?? null, input.manualCarbsG ?? null,
      input.manualProteinG ?? null, input.manualFatG ?? null, recipeId,
    );

    if (Array.isArray(input.ingredients)) {
      db.prepare('DELETE FROM recipe_ingredients WHERE recipe_id = ?').run(recipeId);
      insertIngredients(db, recipe.id, ingredientValues(db, userId, input.ingredients));
    }
    return { saved: true as const, ...recipeWriteSummary(db, userId, recipe.id, includeSummary) };
  })();
}

export function copyRecipe(db: Database.Database, userId: number, recipeId: RecipeId, includeSummary = false) {
  return db.transaction(() => {
    const recipe = findOwnedRecipe(db, userId, recipeId);
    if (!recipe) return null;

    const id = insertRecipe(db, { ...recipe, name: recipe.name + ' (Copy)' });
    // Copy exact stored values, including legacy zero servings and SQLite integer IDs.
    db.prepare(`
      INSERT INTO recipe_ingredients (recipe_id, food_id, servings, qty, unit_label)
      SELECT ?, ri.food_id, ri.servings, ri.qty, ri.unit_label
      ${visibleRecipeIngredients}
      ORDER BY ri.id
    `).run(id, userId, recipeId);
    return { id, ...recipeWriteSummary(db, userId, id, includeSummary) };
  })();
}

export function deleteRecipe(db: Database.Database, userId: number, id: RecipeId): boolean {
  return db.prepare('DELETE FROM recipes WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
}
