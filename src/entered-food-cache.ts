import type { Food } from './types';

interface EnteredFoodHistory {
  userId: number;
  foods: Food[];
}

const changes = new EventTarget();
const pending = new Map<number, { started: number; published: number; inFlight: number }>();
let cached: { key: string; json: string | null; foods: Food[] } | undefined;

function cacheKey(userId: number) {
  return `entered_foods:${userId}`;
}

export function readEnteredFoodCache(userId: number): Food[] {
  const key = cacheKey(userId);
  try {
    const json = localStorage.getItem(key);
    if (cached?.key === key && cached.json === json) return cached.foods;
    const foods: unknown = json ? JSON.parse(json) : null;
    cached = { key, json, foods: Array.isArray(foods) ? foods : [] };
    return cached.foods;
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
