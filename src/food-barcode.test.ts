import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { foods, recipes, setToken } from './api';
import { FoodNotSavedError, NutritionNotKnownError } from './barcode-errors';
import { clearGuestData, setGuestMode } from './local-db';
import { phoneFoods } from './phone-foods';
import { signInAs } from './test/recipe-fixtures';
import { packFood } from './test/food-pack-fixtures';
import { setState } from './state';

const none = { calories: null, carbsG: null, proteinG: null, fatG: null, fiberG: null, sugarG: null };
const product = { name: 'Oat drink', brand: 'Mill', barcode: '012345678905', servingSize: 240, servingUnit: 'ml' };
const unknownAnswer = () => Response.json({ error: 'We found the product but not its nutrition', product }, { status: 404 });

beforeEach(() => {
  localStorage.clear();
  setGuestMode(true);
});
afterEach(() => {
  clearGuestData();
  setGuestMode(false);
  setToken(null);
  setState({ user: null });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function answer(response: () => Response) {
  const fetch = vi.fn(async () => response());
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

it('answers a guest scan from the pack without the network, once per product', async () => {
  const fetch = answer(() => { throw new Error('offline'); });
  vi.spyOn(phoneFoods, 'barcode').mockResolvedValue(packFood('Rolled oats'));
  const first = await foods.barcode('012345678905');
  const second = await foods.barcode('012345678905');
  expect(first.food).toMatchObject({ name: 'Rolled oats', serving_size: 40, calories: 152, source: 'openfoodfacts' });
  expect(second.food.id).toBe(first.food.id);
  expect(fetch).not.toHaveBeenCalled();
});

it('prefers the food the user typed in for that barcode', async () => {
  const pack = vi.spyOn(phoneFoods, 'barcode').mockResolvedValue(packFood('Rolled oats'));
  const { food: mine } = await foods.create({ name: 'My oats', servingSize: 40, calories: 150, barcode: '012345678905' } as never);
  expect((await foods.barcode('0012345678905')).food.id).toBe(mine.id);
  expect(pack).not.toHaveBeenCalled();
});

it('asks the server when the pack has gaps and falls back to the pack when nobody answers', async () => {
  vi.spyOn(phoneFoods, 'barcode').mockResolvedValue(packFood('Rolled oats', { per100: { ...none, calories: 380 } }));
  const fetch = answer(() => Response.json({ error: 'Product not found' }, { status: 404 }));
  const { food } = await foods.barcode('012345678905');
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(food).toMatchObject({ name: 'Rolled oats', calories: 152 });
  expect(food.not_known!.split(',')).toEqual(['carbs_g', 'protein_g', 'fat_g', 'fiber_g', 'sugar_g']);
});

it('reports a product nobody knows the nutrition of, and saves nothing', async () => {
  answer(unknownAnswer);
  const error = await foods.barcode('012345678905').catch((reason: unknown) => reason);
  expect(error).toBeInstanceOf(NutritionNotKnownError);
  expect((error as NutritionNotKnownError).message).toBe('We found the product but not its nutrition');
  expect((error as NutritionNotKnownError).product).toEqual(product);
  expect((await foods.custom()).foods).toEqual([]);
});

it('names the product when only a blank pack record has it', async () => {
  vi.spyOn(phoneFoods, 'barcode').mockResolvedValue(packFood('Rolled oats', { brand: 'Mill', per100: none }));
  answer(() => Response.json({ error: 'Product not found' }, { status: 404 }));
  await expect(foods.barcode('012345678905')).rejects.toMatchObject({ product: { name: 'Rolled oats', brand: 'Mill', barcode: '012345678905' } });
});

it('keeps the ordinary failure for a barcode nobody knows', async () => {
  answer(() => Response.json({ error: 'Product not found' }, { status: 404 }));
  const error = await foods.barcode('1').catch((reason: unknown) => reason);
  expect(error).not.toBeInstanceOf(NutritionNotKnownError);
  expect((error as Error).message).toBe('Product not found');
});

it('tells a signed-in user offline that the found product could not be saved', async () => {
  signInAs(71);
  vi.spyOn(phoneFoods, 'barcode').mockResolvedValue(packFood('Rolled oats'));
  answer(() => { throw new Error('offline'); });
  await expect(foods.barcode('012345678905')).rejects.toBeInstanceOf(FoodNotSavedError);
});

it('corrects a blank guest food in place when it is found again', async () => {
  const old = { id: 7, user_id: 0, name: 'Oats', brand: null, barcode: '0012345678905', serving_size: 100, serving_unit: 'g',
    calories: 0, carbs_g: 0, protein_g: 0, fat_g: 0, fiber_g: 0, sugar_g: 0, source: 'openfoodfacts', source_id: '0012345678905', measures: null };
  localStorage.setItem('guest_foods', JSON.stringify([old]));
  vi.spyOn(phoneFoods, 'barcode').mockResolvedValue(packFood('Rolled oats'));
  const { food } = await foods.barcode('012345678905');
  expect(food).toMatchObject({ id: 7, calories: 152 });
  expect((await foods.custom()).foods.filter(row => row.source === 'openfoodfacts').length).toBeLessThanOrEqual(1);
});

it.each(['readable', 'damaged'])('keeps the serving a guest recipe counts in when it corrects its food, with %s recipes', async recipesAre => {
  const old = { id: 7, user_id: 0, name: 'Oats', brand: null, barcode: null, serving_size: 100, serving_unit: 'g',
    calories: 0, carbs_g: 60, protein_g: 13, fat_g: 7, fiber_g: 0, sugar_g: 0, source: 'openfoodfacts', source_id: '0012345678905', measures: null };
  localStorage.setItem('guest_foods', JSON.stringify([old]));
  localStorage.setItem('guest_next_id', '20');
  if (recipesAre === 'readable') await recipes.create({ name: 'Porridge', totalServings: 1, ingredients: [{ foodId: 7, servings: 0.4 }] });
  else localStorage.setItem('guest_recipes', '{');
  vi.spyOn(phoneFoods, 'barcode').mockResolvedValue(packFood('Rolled oats'));
  const { food } = await foods.barcode('012345678905');
  expect(food).toMatchObject({ id: 7, serving_size: 100, serving_unit: 'g', calories: 380 });
});
