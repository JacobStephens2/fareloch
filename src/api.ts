import { Capacitor } from '@capacitor/core';
import type { User, Food, ExternalFood, MealLog, Recipe, RecipeIngredient, WeightLog, WeightLogInput } from './types';
import type { DailyCheckKey } from '../server/src/daily-checks';
import type { WeightHistory } from '../server/src/weight-measurement';
import { readEnteredFoodCache, refreshEnteredFoodCache } from './entered-food-cache';
import { loadRecipeSearchCache, readRecipeSearchCache, updateRecipeSearchCache, type RecipeList } from './recipe-search-cache';
import { state } from './state';
import {
  isGuestMode,
  clearGuestData,
  localAuth,
  localFoods,
  matchLocalFoods,
  localMeals,
  localRecipes,
  localWeight,
  localWorkoutDays,
  localDailyChecks,
} from './local-db';

export const API_BASE: string = import.meta.env.VITE_API_BASE
  || (Capacitor.isNativePlatform() ? 'https://fareloch.app/api' : '/api');

const TOKEN_KEY = 'mt_token';

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string | null) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // ignore
  }
}

function authHeaders(): Record<string, string> {
  const token = getToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function readResponse<T>(res: Response): Promise<T> {
  let data;
  try {
    data = await res.json();
  } catch {
    throw new Error(`The server returned an unexpected response (HTTP ${res.status}). Please try again.`);
  }
  if (!res.ok) {
    throw new Error(typeof data?.error === 'string' && data.error
      ? data.error
      : `Request failed (HTTP ${res.status}). Please try again.`);
  }
  return data;
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders(),
      ...options?.headers,
    },
    credentials: 'include',
  });

  if (res.status === 401) {
    window.location.hash = '#/login';
    throw new Error('Not authenticated');
  }

  return readResponse<T>(res);
}

// Like request() but doesn't redirect to login on 401 (for endpoints that support optional auth)
async function requestNoAuthRedirect<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders(),
      ...options?.headers,
    },
    credentials: 'include',
  });

  return readResponse<T>(res);
}

// Auth
export const auth = {
  register: async (email: string, password: string, firstName: string) => {
    clearGuestData();
    const res = await request<{ user: User; token?: string }>('/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email, password, firstName }),
    });
    if (res.token) setToken(res.token);
    return res;
  },

  login: async (email: string, password: string) => {
    clearGuestData();
    const res = await request<{ user: User; token?: string }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    if (res.token) setToken(res.token);
    return res;
  },

  me: () => (isGuestMode() ? localAuth.me() : request<{ user: User }>('/auth/me', { cache: 'no-store' })),

  updateProfile: (data: Partial<User>) =>
    isGuestMode()
      ? localAuth.updateProfile(data)
      : request<{ user: User }>('/auth/me', {
          method: 'PUT',
          body: JSON.stringify(data),
        }),

  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ success: boolean }>('/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    }),

  logout: async () => {
    if (isGuestMode()) return localAuth.logout();
    try {
      return await request<{ success: boolean }>('/auth/logout', { method: 'POST' });
    } finally {
      setToken(null);
    }
  },

  verifyEmail: (token: string) =>
    request<{ success: boolean }>('/auth/verify-email', {
      method: 'POST',
      body: JSON.stringify({ token }),
    }),

  forgotPassword: (email: string) =>
    request<{ success: boolean }>('/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),

  resetPassword: (token: string, password: string) =>
    request<{ success: boolean }>('/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ token, password }),
    }),
};

function signedInAccount() {
  return isGuestMode() ? undefined : state.user?.id;
}

function refreshEnteredFoods(userId: number) {
  return refreshEnteredFoodCache(userId, () => requestNoAuthRedirect('/foods/entered', { cache: 'no-store' }));
}

async function refreshAfterMealChange<T>(write: Promise<T>): Promise<T> {
  const userId = signedInAccount();
  const saved = await write;
  if (userId !== undefined && userId === signedInAccount()) void refreshEnteredFoods(userId);
  return saved;
}

// Foods
// Search and barcode hit the server, including when the caller is not signed in.
// Saving an external food on the server requires a signed-in caller.
// Guest mode stores that save on this device, and uses local-db for recent, custom, create, and delete.
export const foods = {
  entered: (q: string): Food[] => {
    if (isGuestMode()) return matchLocalFoods(localFoods.entered(), q);
    const userId = state.user?.id;
    return userId === undefined ? [] : matchLocalFoods(readEnteredFoodCache(userId), q);
  },

  refreshEntered: async () => {
    const userId = signedInAccount();
    if (userId !== undefined) await refreshEnteredFoods(userId);
  },

  search: async (q: string, onSaved?: (foods: Food[]) => void): Promise<{ foods: Food[]; external: ExternalFood[] }> => {
    const guest = isGuestMode();
    const path = `/foods/search?q=${encodeURIComponent(q)}`;
    let completed = false;
    const saved = (guest ? localFoods.search(q)
      : onSaved ? request<{ foods: Food[] }>(`${path}&savedOnly=true`)
      : Promise.resolve<{ foods: Food[] }>({ foods: [] }))
      .then(result => {
        if (!completed && result.foods.length) onSaved?.(result.foods);
        return result.foods;
      }).catch((): Food[] => []);

    try {
      const remote = await (guest ? requestNoAuthRedirect : request)<{ foods: Food[]; external: ExternalFood[] }>(path);
      completed = true;
      return { foods: guest ? await saved : remote.foods, external: remote.external };
    } catch (error) {
      const foods = await saved;
      completed = true;
      if (guest || foods.length) return { foods, external: [] };
      throw error;
    }
  },

  barcode: async (code: string) => {
    if (isGuestMode()) {
      const result = await requestNoAuthRedirect<{ food: Food }>(`/foods/barcode/${code}`);
      // Save to local-db so it can be referenced when logging meals
      const saved = await localFoods.saveExternalToLocal({
        name: result.food.name,
        brand: result.food.brand,
        barcode: result.food.barcode,
        servingSize: result.food.serving_size,
        servingUnit: result.food.serving_unit,
        calories: result.food.calories,
        carbsG: result.food.carbs_g,
        proteinG: result.food.protein_g,
        fatG: result.food.fat_g,
        fiberG: result.food.fiber_g,
        sugarG: result.food.sugar_g,
        source: result.food.source,
        sourceId: result.food.source_id,
        measures: result.food.measures ? JSON.parse(result.food.measures) : undefined,
      });
      return saved;
    }
    return request<{ food: Food }>(`/foods/barcode/${code}`);
  },

  recent: () => (isGuestMode() ? localFoods.recent() : request<{ foods: Food[] }>('/foods/recent')),

  custom: () => (isGuestMode() ? localFoods.custom() : request<{ foods: Food[] }>('/foods/custom')),

  create: (data: Partial<Food>) =>
    isGuestMode()
      ? localFoods.create(data)
      : request<{ food: Food }>('/foods', {
          method: 'POST',
          body: JSON.stringify({
            name: data.name,
            brand: data.brand,
            barcode: data.barcode,
            servingSize: data.serving_size,
            servingUnit: data.serving_unit,
            calories: data.calories,
            carbsG: data.carbs_g,
            proteinG: data.protein_g,
            fatG: data.fat_g,
            fiberG: data.fiber_g,
            sugarG: data.sugar_g,
          }),
        }),

  saveExternal: (data: ExternalFood) => {
    if (isGuestMode()) {
      // Save to local-db instead of server
      return localFoods.saveExternalToLocal(data);
    }
    return request<{ food: Food }>('/foods/save-external', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  delete: (id: number) =>
    isGuestMode() ? localFoods.delete(id) : request<{ success: boolean }>(`/foods/${id}`, { method: 'DELETE' }),
};

// Meals
export const meals = {
  getByDate: (date: string) =>
    isGuestMode() ? localMeals.getByDate(date) : request<{ meals: MealLog[] }>(`/meals/${date}`),

  getTotals: (startDate: string, endDate: string) =>
    isGuestMode()
      ? localMeals.getTotals(startDate, endDate)
      : request<{
          totals: { date: string; total_calories: number; total_carbs: number; total_protein: number; total_fat: number }[];
        }>(`/meals/totals/${startDate}/${endDate}`),

  log: (data: {
    date: string;
    mealType: string;
    foodId?: number;
    recipeId?: number;
    servings?: number;
    calories?: number;
    carbsG?: number;
    proteinG?: number;
    fatG?: number;
    note?: string;
    unitLabel?: string;
    unitScale?: number;
  }) =>
    isGuestMode()
      ? localMeals.log(data)
      : refreshAfterMealChange(request<{ meal: MealLog }>('/meals', {
          method: 'POST',
          body: JSON.stringify(data),
        })),

  quickLog: (data: {
    date: string;
    mealType: string;
    name?: string;
    calories?: number;
    carbsG?: number;
    proteinG?: number;
    fatG?: number;
  }) =>
    isGuestMode()
      ? localMeals.quickLog(data)
      : refreshAfterMealChange(request<{ meal: MealLog }>('/meals/quick', {
          method: 'POST',
          body: JSON.stringify(data),
        })),

  update: (id: number, data: { servings?: number; mealType?: string; calories?: number; carbsG?: number; proteinG?: number; fatG?: number }) =>
    isGuestMode()
      ? localMeals.update(id, data)
      : refreshAfterMealChange(request<{ meal: MealLog }>(`/meals/${id}`, {
          method: 'PUT',
          body: JSON.stringify(data),
        })),

  delete: (id: number) =>
    isGuestMode()
      ? localMeals.delete(id)
      : refreshAfterMealChange(request<{ success: boolean }>(`/meals/${id}`, { method: 'DELETE' })),

  copy: (fromDate: string, toDate: string) =>
    isGuestMode()
      ? localMeals.copy(fromDate, toDate)
      : refreshAfterMealChange(request<{ copied: number }>('/meals/copy', {
          method: 'POST',
          body: JSON.stringify({ fromDate, toDate }),
        })),
};

function captureRecipeAccount() {
  const userId = signedInAccount();
  const token = getToken();
  return { userId, isCurrent: () => userId === signedInAccount() && token === getToken() };
}

async function readSignedInRecipes(load: () => Promise<RecipeList>, isViewCurrent = () => true) {
  const { userId, isCurrent } = captureRecipeAccount();
  if (userId === undefined) return load();
  const canPublish = () => isCurrent() && isViewCurrent();
  try {
    return await loadRecipeSearchCache(userId, load, canPublish);
  } catch (error) {
    if (error instanceof TypeError && canPublish()) {
      const recipes = readRecipeSearchCache(userId);
      if (recipes) return { userId, recipes };
    }
    throw error;
  }
}

async function refreshSavedRecipes(signal?: AbortSignal, isViewCurrent?: () => boolean) {
  try {
    await readSignedInRecipes(() => requestNoAuthRedirect<RecipeList>('/recipes', { cache: 'no-store', signal }), isViewCurrent);
  } catch {
    // Keep the last available snapshot during offline use.
  }
}

async function writeRecipe<T extends { summary?: Recipe; userId?: number; success?: boolean }>(
  path: string, options: RequestInit, deletedId?: number,
): Promise<T> {
  const { userId, isCurrent } = captureRecipeAccount();
  const saved = await request<T>(userId === undefined ? path : `${path}?includeSummary=true`, options);
  if (userId === undefined || !isCurrent() || saved.success === false ||
    (saved.userId !== undefined && saved.userId !== userId)) return saved;

  if (saved.summary) updateRecipeSearchCache(userId, saved.summary.id, saved.summary);
  else if (deletedId !== undefined && saved.userId === userId) updateRecipeSearchCache(userId, deletedId);
  // Reconcile the complete list after writes, including responses from older API versions.
  void refreshSavedRecipes();
  return saved;
}

// Recipes
export const recipes = {
  savedMatches(query: string): Recipe[] {
    const name = query.trim().toLowerCase();
    if (!name) return [];
    const matchesName = (candidate: string) => candidate.toLowerCase().includes(name);
    if (!isGuestMode()) {
      const userId = signedInAccount();
      const cached = userId === undefined ? undefined : readRecipeSearchCache(userId);
      return cached?.filter(recipe => matchesName(recipe.name)) ?? [];
    }
    try {
      return localRecipes.findByName(matchesName);
    } catch {
      // An unavailable Guest Recipe store should not interrupt Food search.
      return [];
    }
  },

  refreshSaved: refreshSavedRecipes,

  list: (isViewCurrent?: () => boolean) => isGuestMode() ? localRecipes.list()
    : readSignedInRecipes(() => request<RecipeList>('/recipes', { cache: 'no-store' }), isViewCurrent),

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
        }),

  delete: (id: number) =>
    isGuestMode() ? localRecipes.delete(id)
      : writeRecipe<{ success: boolean; userId?: number }>(`/recipes/${id}`, { method: 'DELETE' }, id),

  copy: (id: number) =>
    isGuestMode()
      ? localRecipes.copy(id)
      : writeRecipe<{ recipe: { id: number }; summary?: Recipe }>(`/recipes/${id}/copy`, { method: 'POST' }),
};

// Daily checks
export const dailyChecks = {
  get: (date: string) =>
    isGuestMode()
      ? localDailyChecks.get(date)
      : request<{ checks: string[] }>(`/daily-checks/${date}`),

  set: (date: string, key: DailyCheckKey, checked: boolean) =>
    isGuestMode()
      ? localDailyChecks.set(date, key, checked)
      : request<{ checks: string[] }>(`/daily-checks/${date}`, {
          method: 'PUT',
          body: JSON.stringify({ key, checked }),
        }),
};

// Workout days
export const workoutDays = {
  get: (date: string) =>
    isGuestMode()
      ? localWorkoutDays.get(date)
      : request<{ isWorkoutDay: boolean }>(`/workout-days/${date}`),

  set: (date: string, isWorkoutDay: boolean) =>
    isGuestMode()
      ? localWorkoutDays.set(date, isWorkoutDay)
      : request<{ isWorkoutDay: boolean }>(`/workout-days/${date}`, {
          method: 'PUT',
          body: JSON.stringify({ isWorkoutDay }),
        }),
};

// Weight
export const weight = {
  list: async (limit?: number): Promise<WeightHistory> => {
    if (isGuestMode()) return localWeight.list(limit);
    const { logs, entries, latestWaist } = await request<{
      logs: WeightLog[];
      entries?: WeightLog[];
      latestWaist?: WeightLog | null;
    }>(`/weight${limit ? `?limit=${limit}` : ''}`);
    return { logs: entries ?? logs, weightLogs: entries ? logs : undefined, latestWaist };
  },

  log: (entry: WeightLogInput) =>
    isGuestMode()
      ? localWeight.log(entry)
      : request<{ log: WeightLog }>('/weight', {
          method: 'POST',
          body: JSON.stringify(entry),
        }),

  edit: (id: number, changes: Partial<WeightLogInput>) =>
    isGuestMode()
      ? localWeight.edit(id, changes)
      : request<{ log: WeightLog }>(`/weight/${id}`, {
          method: 'PUT',
          body: JSON.stringify(changes),
        }),

  delete: (id: number) =>
    isGuestMode() ? localWeight.delete(id) : request<{ success: boolean }>(`/weight/${id}`, { method: 'DELETE' }),
};
