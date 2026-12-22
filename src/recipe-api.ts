import { getToken, request, requestNoAuthRedirect } from './api-request';
import { isGuestMode, localRecipes } from './local-db';
import { state } from './state';
import type { Recipe, RecipeIngredient } from './types';

interface RecipeList {
  recipes: Recipe[];
  userId?: number;
}

interface RecipeSummarySnapshot {
  stored: string | null;
  recipes: Recipe[] | undefined;
}

interface AccountSummaries {
  userId: number;
  order: number;
  complete?: RecipeList;
  snapshot?: RecipeSummarySnapshot;
  deletedIds: Set<number>;
  changes: EventTarget;
}

const accounts = new Map<number, AccountSummaries>();
let revision = 0;

function summariesFor(userId: number): AccountSummaries {
  let account = accounts.get(userId);
  if (!account) {
    account = { userId, order: 0, deletedIds: new Set(), changes: new EventTarget() };
    accounts.set(userId, account);
  }
  return account;
}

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

function isRecipeList(value: unknown, userId: number): value is RecipeList {
  if (!value || typeof value !== 'object') return false;
  const list = value as Partial<RecipeList>;
  return (list.userId === undefined || list.userId === userId) &&
    Array.isArray(list.recipes) && list.recipes.every(recipe => isRecipeSummary(recipe, userId));
}

function readSnapshot(account: AccountSummaries): Recipe[] | undefined {
  const previous = account.snapshot;
  let stored;
  try {
    stored = localStorage.getItem(cacheKey(account.userId));
  } catch {
    return previous?.recipes;
  }
  if (previous && previous.stored === stored) return previous.recipes;

  let recipes: Recipe[] | undefined;
  if (stored) {
    try {
      const parsed: unknown = JSON.parse(stored);
      if (Array.isArray(parsed)) recipes = parsed.filter(recipe => isRecipeSummary(recipe, account.userId));
    } catch {
      // A corrupt device snapshot can be replaced by the next successful list.
    }
  }
  account.snapshot = { stored, recipes };
  return recipes;
}

function publish(account: AccountSummaries, recipes: Recipe[]) {
  const previous = readSnapshot(account);
  const json = JSON.stringify(recipes);
  if (json === JSON.stringify(previous)) return;

  let stored = account.snapshot?.stored ?? null;
  try {
    localStorage.setItem(cacheKey(account.userId), json);
    stored = json;
  } catch {
    // Keep the current session usable when the device cannot persist the snapshot.
  }
  account.snapshot = { stored, recipes };
  account.changes.dispatchEvent(new Event('change'));
}

function captureRecipeAccount() {
  const userId = state.user?.id;
  if (isGuestMode() || userId === undefined) return;
  const token = getToken();
  return { userId, isCurrent: () => !isGuestMode() && userId === state.user?.id && token === getToken() };
}

async function readSignedInRecipes(
  userId: number, isCurrent: () => boolean, { background = false, signal }: {
    background?: boolean;
    signal?: AbortSignal;
  } = {},
): Promise<RecipeList> {
  const account = summariesFor(userId);
  const options = { cache: 'no-store' as const, signal };
  while (isCurrent()) {
    const order = ++revision;
    let result: unknown;
    try {
      result = await (background
        ? requestNoAuthRedirect('/recipes', options)
        : request('/recipes', options, isCurrent));
    } catch (error) {
      if (!isCurrent() || background) break;
      if (error instanceof TypeError) {
        const recipes = readSnapshot(account);
        if (recipes) return { userId, recipes };
      }
      throw error;
    }
    if (!isCurrent()) break;
    if (!isRecipeList(result, userId)) {
      if (background) break;
      throw new Error('Invalid Recipe list');
    }
    if (order > account.order) {
      account.order = order;
      account.complete = result;
      publish(account, result.recipes);
      if (isCurrent()) return result;
      break;
    }
    if (background) break;
    if (account.complete) return account.complete;
    // A confirmed mutation can leave a partial snapshot. Fetch a complete list for the live view.
  }
  return { recipes: [] };
}

async function writeRecipe<T extends { summary?: Recipe; userId?: number; success?: boolean }>(
  path: string, options: RequestInit, targetId?: number,
): Promise<T> {
  const captured = captureRecipeAccount();
  const saved = await request<T>(captured ? `${path}?includeSummary=true` : path, options);
  if (!captured || !captured.isCurrent() || saved.success === false ||
    (saved.userId !== undefined && saved.userId !== captured.userId)) return saved;

  const { userId, isCurrent } = captured;
  const account = summariesFor(userId);
  const summary = isRecipeSummary(saved.summary, userId) ? saved.summary : undefined;
  const deletedId = options.method === 'DELETE' ? targetId : undefined;
  // A delayed mutation for a deleted Recipe cannot supersede post-delete reads.
  if (deletedId === undefined && (
    (targetId !== undefined && account.deletedIds.has(targetId)) ||
    (summary && account.deletedIds.has(summary.id))
  )) return saved;
  account.order = ++revision;
  account.complete = undefined;

  if (deletedId !== undefined) {
    // Recipe IDs are never reused. A delayed mutation response cannot undo a confirmed delete.
    account.deletedIds.add(deletedId);
    if (saved.userId === userId) {
      publish(account, (readSnapshot(account) ?? []).filter(recipe => recipe.id !== deletedId));
    }
  } else if (summary) {
    const recipes = (readSnapshot(account) ?? []).filter(recipe => recipe.id !== summary.id);
    publish(account, [...recipes, summary]);
  }

  void readSignedInRecipes(userId, isCurrent, { background: true });
  return saved;
}

export const recipes = {
  savedMatches(query: string): Recipe[] {
    const name = query.trim().toLowerCase();
    if (!name) return [];
    const matchesName = (candidate: string) => candidate.toLowerCase().includes(name);
    if (!isGuestMode()) {
      const userId = state.user?.id;
      const snapshot = userId === undefined ? undefined : readSnapshot(summariesFor(userId));
      return snapshot?.filter(recipe => matchesName(recipe.name)) ?? [];
    }
    try {
      return localRecipes.findByName(matchesName);
    } catch {
      // An unavailable Guest Recipe store should not interrupt Food search.
      return [];
    }
  },

  observeSaved(onChange: () => void, signal: AbortSignal, isViewCurrent: () => boolean) {
    const captured = captureRecipeAccount();
    if (!captured) return;
    const { userId } = captured;
    const isCurrent = () => !signal.aborted && captured.isCurrent() && isViewCurrent();
    if (!isCurrent()) return;
    summariesFor(userId).changes.addEventListener('change', () => {
      if (isCurrent()) onChange();
    }, { signal });
    void readSignedInRecipes(userId, isCurrent, { background: true, signal });
  },

  list(isViewCurrent = () => true) {
    if (isGuestMode()) return localRecipes.list();
    const captured = captureRecipeAccount();
    if (!captured) return request<RecipeList>('/recipes', { cache: 'no-store' });
    return readSignedInRecipes(captured.userId, () => captured.isCurrent() && isViewCurrent());
  },

  get: (id: number) =>
    isGuestMode()
      ? localRecipes.get(id)
      : request<{ recipe: Recipe; ingredients: RecipeIngredient[] }>(`/recipes/${id}`),

  create: (data: {
    name: string;
    totalServings: number;
    servingUnit?: string;
    ingredients: { foodId: number; servings: number; qty?: number; unitLabel?: string }[];
    manualCalories?: number | null;
    manualCarbsG?: number | null;
    manualProteinG?: number | null;
    manualFatG?: number | null;
  }) =>
    isGuestMode()
      ? localRecipes.create(data)
      : writeRecipe<{ recipe: { id: number }; summary?: Recipe }>('/recipes', {
          method: 'POST',
          body: JSON.stringify(data),
        }),

  update: (
    id: number,
    data: {
      name?: string;
      totalServings?: number;
      servingUnit?: string;
      ingredients?: { foodId: number; servings: number; qty?: number; unitLabel?: string }[];
      manualCalories?: number | null;
      manualCarbsG?: number | null;
      manualProteinG?: number | null;
      manualFatG?: number | null;
    }
  ) =>
    isGuestMode()
      ? localRecipes.update(id, data)
      : writeRecipe<{ success: boolean; summary?: Recipe }>(`/recipes/${id}`, {
          method: 'PUT',
          body: JSON.stringify(data),
        }, id),

  delete: (id: number) =>
    isGuestMode() ? localRecipes.delete(id)
      : writeRecipe<{ success: boolean; userId?: number }>(`/recipes/${id}`, { method: 'DELETE' }, id),

  copy: (id: number) =>
    isGuestMode()
      ? localRecipes.copy(id)
      : writeRecipe<{ recipe: { id: number }; summary?: Recipe }>(`/recipes/${id}/copy`, { method: 'POST' }),
};
