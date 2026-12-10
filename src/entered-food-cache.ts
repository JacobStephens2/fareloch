import type { Food } from './types';

interface EnteredFoodHistory {
  userId: number;
  foods: Food[];
}

const changes = new EventTarget();
const pending = new Map<number, symbol>();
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
  const revision = Symbol();
  pending.set(userId, revision);
  try {
    const response = await load();
    // Concurrent refreshes and credentials changes must not publish into the wrong snapshot.
    if (pending.get(userId) !== revision || response.userId !== userId) return;
    const key = cacheKey(userId);
    const json = JSON.stringify(response.foods);
    if (localStorage.getItem(key) === json) return;
    localStorage.setItem(key, json);
    changes.dispatchEvent(new Event('change'));
  } catch {
    // Preserve the last usable history if the network or storage is unavailable.
  } finally {
    if (pending.get(userId) === revision) pending.delete(userId);
  }
}

export function watchEnteredFoodCache(onChange: () => void, signal: AbortSignal) {
  changes.addEventListener('change', onChange, { signal });
}
