import { createFoodPack, type FoodPack, type FoodPackOptions } from './index.ts';

/** The worker as source text, put here by scripts/food-pack/bundle.mjs. */
declare const FOOD_PACK_WORKER_SOURCE: string;

/** Entry for one plain script: `FarelochFoodPack.createFoodPack({ baseUrl: 'foods-pack/' })`. */
function create(options: FoodPackOptions): FoodPack {
  return createFoodPack({
    startWorker: () => new Worker(URL.createObjectURL(new Blob([FOOD_PACK_WORKER_SOURCE], { type: 'text/javascript' }))),
    ...options,
  });
}

(globalThis as typeof globalThis & { FarelochFoodPack?: unknown }).FarelochFoodPack = { createFoodPack: create };
