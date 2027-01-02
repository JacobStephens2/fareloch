import type { Food } from './types';

interface EnteredFoodHistory {
  userId: number;
  foods: Food[];
  // Saved Foods no Meal uses yet. An older server leaves this out.
  saved?: Food[];
}

const changes = new EventTarget();
const pending = new Map<number, { started: number; published: number; inFlight: number }>();
const cached = new Map<string, { json: string | null; foods: Food[] }>();

function cacheKey(userId: number) {
  return `entered_foods:${userId}`;
}

function savedKey(userId: number) {
  return `saved_foods:${userId}`;
}

export function readEnteredFoodCache(userId: number): Food[] {
  return readFoods(cacheKey(userId));
}

export function readSavedFoodCache(userId: number): Food[] {
  return readFoods(savedKey(userId));
}

function readFoods(key: string): Food[] {
  try {
    const json = localStorage.getItem(key);
    const last = cached.get(key);
    if (last && last.json === json) return last.foods;
    const parsed: unknown = json ? JSON.parse(json) : null;
    const foods = Array.isArray(parsed) ? parsed : [];
    cached.set(key, { json, foods });
    return foods;
  } catch {
    return [];
  }
}

export async function refreshEnteredFoodCache(userId: number, load: () => Promise<EnteredFoodHistory>) {
  const refreshes = pending.get(userId) ?? { started: 0, published: 0, inFlight: 0 };
  pending.set(userId, refreshes);
  const revision = ++refreshes.started;
  refreshes.inFlight++;
  try {
    const response = await load();
    // A newer successful snapshot supersedes older responses. A failed refresh leaves them usable.
    if (revision < refreshes.published || response.userId !== userId) return;
    const key = cacheKey(userId);
    const json = JSON.stringify(response.foods);
    const changed = localStorage.getItem(key) !== json;
    if (changed) localStorage.setItem(key, json);
    refreshes.published = revision;
    if (response.saved) {
      try { localStorage.setItem(savedKey(userId), JSON.stringify(response.saved)); } catch { /* Entered Foods matter more. */ }
    }
    if (changed) changes.dispatchEvent(new Event('change'));
  } catch {
    // Preserve the last usable history if the network or storage is unavailable.
  } finally {
    if (--refreshes.inFlight === 0) pending.delete(userId);
  }
}

export function watchEnteredFoodCache(onChange: () => void, signal: AbortSignal) {
  changes.addEventListener('change', onChange, { signal });
}
