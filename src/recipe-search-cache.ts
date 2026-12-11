import type { Recipe } from './types';

export interface RecipeList {
  recipes: Recipe[];
  userId?: number;
}

interface Snapshot {
  stored: string | null;
  recipes: Recipe[] | undefined;
}

const changes = new EventTarget();
const snapshots = new Map<number, Snapshot>();
const published = new Map<number, number>();
const deletedRecipes = new Map<number, Set<number>>();
let revision = 0;

function cacheKey(userId: number) {
  return `recipe_search:${userId}`;
}

function isRecipeSummary(value: unknown, userId: number): value is Recipe {
  if (!value || typeof value !== 'object') return false;
  const recipe = value as Partial<Recipe>;
  return recipe.user_id === userId && Number.isSafeInteger(recipe.id) &&
    typeof recipe.name === 'string' && Number.isFinite(recipe.total_servings) &&
    (typeof recipe.serving_unit === 'string' || recipe.serving_unit === null) &&
    Number.isFinite(recipe.ingredientCount) && !!recipe.perServing &&
    [recipe.perServing.calories, recipe.perServing.carbsG, recipe.perServing.proteinG, recipe.perServing.fatG].every(Number.isFinite);
}

export function readRecipeSearchCache(userId: number): Recipe[] | undefined {
  const previous = snapshots.get(userId);
  let stored;
  try {
    stored = localStorage.getItem(cacheKey(userId));
  } catch {
    return previous?.recipes;
  }
  if (previous && previous.stored === stored) return previous.recipes;

  let recipes: Recipe[] | undefined;
  if (stored) {
    try {
      const parsed: unknown = JSON.parse(stored);
      if (Array.isArray(parsed)) recipes = parsed.filter(recipe => isRecipeSummary(recipe, userId));
    } catch {
      // A corrupt device cache can be replaced by the next successful list.
    }
  }
  snapshots.set(userId, { stored, recipes });
  return recipes;
}

function publish(userId: number, current: number, recipes: Recipe[]) {
  const previous = readRecipeSearchCache(userId);
  const json = JSON.stringify(recipes);
  published.set(userId, current);
  if (json === JSON.stringify(previous)) return;

  let stored = snapshots.get(userId)?.stored ?? null;
  try {
    localStorage.setItem(cacheKey(userId), json);
    stored = json;
  } catch {
    // Keep the current session usable when the device cannot persist the cache.
  }
  snapshots.set(userId, { stored, recipes });
  changes.dispatchEvent(new Event('change'));
}

export async function loadRecipeSearchCache(userId: number, load: () => Promise<RecipeList>, isCurrent: () => boolean) {
  const current = ++revision;
  const result = await load();
  if (isCurrent() && current > (published.get(userId) ?? 0) &&
    (result.userId === undefined || result.userId === userId) &&
    result.recipes.every(recipe => isRecipeSummary(recipe, userId))) {
    publish(userId, current, result.recipes);
  }
  return result;
}

export function updateRecipeSearchCache(userId: number, id: number, summary?: Recipe) {
  const deleted = deletedRecipes.get(userId) ?? new Set<number>();
  if (summary) {
    if (deleted.has(id) || !isRecipeSummary(summary, userId)) return;
  } else {
    // Recipe IDs are never reused. A delayed write response cannot undo a confirmed delete.
    deleted.add(id);
    deletedRecipes.set(userId, deleted);
  }
  const recipes = (readRecipeSearchCache(userId) ?? []).filter(recipe => recipe.id !== id);
  if (summary) recipes.push(summary);
  // Reads started before a confirmed write cannot restore older names or deleted recipes.
  publish(userId, ++revision, recipes);
}

export function watchRecipeSearchCache(onChange: () => void, signal: AbortSignal) {
  changes.addEventListener('change', onChange, { signal });
}
