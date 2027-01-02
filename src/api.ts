import type { User, Food, NewFood, ExternalFood, UnknownProduct, MealLog, WeightLog, WeightLogInput } from './types';
import type { DailyCheckKey } from '../server/src/daily-checks';
import type { WeightHistory } from '../server/src/weight-measurement';
import { readEnteredFoodCache, readSavedFoodCache, refreshEnteredFoodCache } from './entered-food-cache';
import { ApiError, request, requestNoAuthRedirect, setToken } from './api-request';
import { FoodNotSavedError, NutritionNotKnownError } from './barcode-errors';
import { externalNumbers } from './known-nutrition';
import { packFoodToExternal, sameBarcode } from './pack-foods';
import { phoneFoods } from './phone-foods';
import { hasAllMacros } from '../server/src/nutrition';
import { state } from './state';
import {
  isGuestMode,
  clearGuestData,
  localAuth,
  localFoods,
  matchLocalFoods,
  localMeals,
  localWeight,
  localWorkoutDays,
  localDailyChecks,
} from './local-db';

export { API_BASE, getToken, setToken } from './api-request';
export { recipes } from './recipe-api';

// Earlier PWA workers stored signed-in API reads in this shared cache.
async function clearApiResponseCache() {
  try {
    await globalThis.caches?.delete('api-cache');
  } catch {
    // CacheStorage can be unavailable or blocked; logout still completes.
  }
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

  me: (canRedirectToLogin?: () => boolean) => isGuestMode()
    ? localAuth.me()
    : request<{ user: User }>('/auth/me', { cache: 'no-store' }, canRedirectToLogin),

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
      await clearApiResponseCache();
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

function savedOnDevice(): Food[] {
  if (isGuestMode()) return localFoods.all();
  const userId = state.user?.id;
  return userId === undefined ? [] : [...readEnteredFoodCache(userId), ...readSavedFoodCache(userId)];
}

async function scanOnline(code: string): Promise<{ food: Food }> {
  const path = `/foods/barcode/${code}`;
  if (!isGuestMode()) return request<{ food: Food }>(path);
  const { food } = await requestNoAuthRedirect<{ food: Food }>(path);
  // Save to local-db so it can be referenced when logging meals
  return localFoods.saveExternalToLocal({
    name: food.name,
    brand: food.brand,
    barcode: food.barcode,
    servingSize: food.serving_size,
    servingUnit: food.serving_unit,
    ...externalNumbers(food),
    source: food.source,
    sourceId: food.source_id,
    measures: food.measures ? JSON.parse(food.measures) : undefined,
  });
}

async function saveScanned(product: ExternalFood): Promise<{ food: Food }> {
  try {
    return await foods.saveExternal(product);
  } catch {
    throw new FoodNotSavedError(product.name);
  }
}

function productWithoutNutrition(error: unknown): UnknownProduct | undefined {
  const data = error instanceof ApiError ? error.data as { product?: UnknownProduct } | null : null;
  return data?.product;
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

  // The Saved Foods this device already knows about, without asking the server.
  saved: (q: string): Food[] => matchLocalFoods(savedOnDevice(), q),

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

  // Asks what is nearest first: a food the user typed in, then the Food pack, then the server.
  barcode: async (code: string): Promise<{ food: Food }> => {
    const typedIn = savedOnDevice().find(food => food.source === 'manual' && sameBarcode(food.barcode, code));
    if (typedIn) return { food: typedIn };

    const packed = await phoneFoods.barcode(code).catch(() => null);
    const product = packed && { ...packFoodToExternal(packed), barcode: code };
    if (product && hasAllMacros(product)) return saveScanned(product);
    try {
      return await scanOnline(code);
    } catch (error) {
      if (product && product.calories !== null) return saveScanned(product);
      const named = productWithoutNutrition(error) ?? product;
      throw named ? new NutritionNotKnownError(named) : error;
    }
  },

  recent: () => (isGuestMode() ? localFoods.recent() : request<{ foods: Food[] }>('/foods/recent')),

  custom: () => (isGuestMode() ? localFoods.custom() : request<{ foods: Food[] }>('/foods/custom')),

  create: (data: NewFood) =>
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
