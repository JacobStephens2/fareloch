import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { auth, foods, meals, recipes } from '../api';
import { NutritionNotKnownError } from '../barcode-errors';
import { setGuestMode } from '../local-db';
import { route, startRouter } from '../router';
import { deferred, externalFood, food } from '../test/food-search-fixtures';
import { change, click, go } from '../test/recipe-editor-fixtures';
import { state } from '../state';
import type { Food } from '../types';
import { logFoodView } from './log-food';
import { recipeEditView } from './recipes';
import { settingsView } from './settings';

const find = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const value = (id: string) => find<HTMLInputElement>(`#${id}`).value;
const settle = () => vi.advanceTimersByTimeAsync(0);
const blank = (over: Partial<Food> = {}): Food => ({
  ...food('Oat drink'), brand: 'Mill', barcode: '012345678905', source: 'openfoodfacts', source_id: '012345678905',
  calories: 0, carbs_g: 0, protein_g: 0, fat_g: 0, ...over,
});
const product = { name: 'Oat drink', brand: 'Mill', barcode: '012345678905', servingSize: 240, servingUnit: 'ml' };

beforeAll(() => {
  document.body.innerHTML = '<div id="app"></div>';
  window.history.replaceState(null, '', '#/other');
  route('/log', logFoodView);
  route('/recipes/:id', recipeEditView);
  route('/settings', settingsView);
  route('/other', () => ({ html: '<p>Other screen</p>', init() {} }));
  startRouter();
});
beforeEach(() => {
  localStorage.clear();
  setGuestMode(true);
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ foods: [], external: [] })));
});
afterEach(() => {
  go('/other');
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('a blank saved Food is looked up again, then entered from its label with the barcode kept', async () => {
  localStorage.setItem('guest_foods', JSON.stringify([blank()]));
  vi.spyOn(foods, 'recent').mockResolvedValue({ foods: [blank()] });
  const lookup = vi.spyOn(foods, 'barcode').mockRejectedValue(new NutritionNotKnownError(product));
  go('/log?date=2026-04-01&meal=lunch');
  await settle();
  expect(find('#tab-content .food-item').textContent).toContain('Nutrition not known');
  click('#tab-content .food-item');
  await settle();
  expect(lookup).toHaveBeenCalledExactlyOnceWith('012345678905');
  expect(find('#tab-content').textContent).toContain('We found the product but not its nutrition');
  expect([value('cf-name'), value('cf-brand'), value('cf-serving'), value('cf-unit')]).toEqual(['Oat drink', 'Mill', '240', 'ml']);
  expect(find<HTMLInputElement>('#cf-cal').required).toBe(true);
  expect((await meals.getByDate('2026-04-01')).meals).toEqual([]);

  change('cf-cal', '120');
  find('#tab-content form').dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
  expect(find('#modal-food-name').textContent).toBe('Oat drink');
  expect((await foods.custom()).foods).toContainEqual(expect.objectContaining({
    name: 'Oat drink', brand: 'Mill', barcode: '012345678905', serving_size: 240, serving_unit: 'ml', calories: 120,
    not_known: 'carbs_g,protein_g,fat_g',
  }));
  expect(find('#food-detail-modal .not-known-note').textContent).toBe('Carbs, protein and fat not known, counted as 0 g');
});

it('logs a blank saved Food with the numbers a new lookup finds', async () => {
  vi.spyOn(foods, 'recent').mockResolvedValue({ foods: [blank()] });
  vi.spyOn(foods, 'barcode').mockResolvedValue({ food: blank({ calories: 120, fetched_at: '2026-12-31' }) });
  go('/log?date=2026-04-01&meal=lunch');
  await settle();
  click('#tab-content .food-item');
  await settle();
  expect(find('#food-detail-modal').textContent).toContain('120');
});

it('offers no quick add for a Food without calories', async () => {
  vi.spyOn(foods, 'recent').mockResolvedValue({ foods: [blank(), { ...food('Rice'), id: 2 }] });
  go('/log?date=2026-04-01&meal=lunch');
  click('[data-tab="recent"]');
  await settle();
  const rows = document.querySelectorAll('#tab-content .food-item');
  expect([...rows].map(row => row.querySelectorAll('button').length)).toEqual([0, 1]);
});

it('says in the meal form that an amount is not known instead of showing 0', async () => {
  vi.spyOn(foods, 'recent').mockResolvedValue({ foods: [{ ...food('Crackers'), fat_g: 0, not_known: 'fat_g' }] });
  go('/log?date=2026-04-01&meal=lunch');
  await settle();
  expect(find('#tab-content .food-item').textContent).toContain('Fat not known');
  click('#tab-content .food-item');
  const lines = [...document.querySelectorAll('#food-detail-modal .modal-macro')].map(line => line.textContent!.replace(/\s+/g, ' ').trim());
  expect(lines.find(line => line.endsWith('fat'))).toContain('Not known');
  expect(find('#food-detail-modal').textContent).toContain('F not known');
});

it('a recipe ingredient without nutrition is entered from its label in the ingredient modal', async () => {
  vi.mocked(fetch).mockImplementation(async () => Response.json({
    foods: [], external: [{ ...externalFood('Oat drink'), barcode: '012345678905', calories: null, carbsG: null, proteinG: null, fatG: null }],
  }));
  go('/recipes/new');
  change('ing-search', 'oat');
  await vi.advanceTimersByTimeAsync(400);
  click('#ing-results .food-item');
  await settle();
  const form = find('#ing-modal-body form');
  expect(find('#ing-modal').classList.contains('hidden')).toBe(false);
  expect(form.closest('#recipe-form')).toBeNull();
  expect(form.querySelector('button[type=submit]')!.textContent).toBe('Create & Add Ingredient');
  change('cf-cal', '60');
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
  click('#ing-add-btn');
  expect(find('.ingredient-name').textContent).toBe('Oat drink');
});

it('a late ingredient lookup does not replace the ingredient opened meanwhile', async () => {
  const lookup = deferred<{ food: Food }>();
  vi.spyOn(foods, 'barcode').mockReturnValue(lookup.promise);
  vi.mocked(fetch).mockImplementation(async () => Response.json({ foods: [], external: [externalFood('Rice')] }));
  localStorage.setItem('guest_foods', JSON.stringify([{ ...blank(), name: 'Rice drink' }]));
  go('/recipes/new');
  change('ing-search', 'rice');
  await vi.advanceTimersByTimeAsync(400);
  const [saved, rice] = document.querySelectorAll<HTMLElement>('#ing-results .food-item');
  saved.click();
  rice.click();
  await settle();
  expect(find('#ing-modal-name').textContent).toBe('Rice');
  lookup.resolve({ food: { ...food('Rice drink'), id: 9 } });
  await settle();
  expect(find('#ing-modal-name').textContent).toBe('Rice');
});

it('credits the food databases in Settings and beside both searches', async () => {
  state.user = (await auth.updateProfile({ currentWeightLbs: 200 })).user;
  for (const [path, place] of [['/settings', '.food-data-notice'], ['/log', '.api-legend'], ['/recipes/new', '.api-legend']]) {
    go(path);
    const links = [...find(place).querySelectorAll('a')].map(link => link.href);
    expect(links).toContain('https://world.openfoodfacts.org/');
    expect(links).toContain('https://opendatacommons.org/licenses/odbl/1-0/');
    expect(links).toContain('https://fdc.nal.usda.gov/');
  }
  go('/settings');
  expect(find('#phone-foods').classList.contains('hidden')).toBe(true);
  go('/other');
  state.user = null;
});

it('shows no 0 kcal for an old saved Food whose macros say otherwise', async () => {
  const oats = blank({ name: 'Oats', serving_size: 40, serving_unit: 'g', carbs_g: 27, protein_g: 5, fat_g: 3 });
  const sweetener = blank({ id: 2, name: 'Erythritol', serving_size: 4, serving_unit: 'g', carbs_g: 4 });
  vi.spyOn(foods, 'recent').mockResolvedValue({ foods: [oats, sweetener] });
  go('/log?date=2026-04-01&meal=lunch');
  click('[data-tab="recent"]');
  await settle();
  const rows = [...document.querySelectorAll('#tab-content .food-item')];
  expect(rows.map(row => row.textContent!.includes('Calories not known'))).toEqual([true, false]);
  expect(rows.map(row => row.querySelectorAll('button').length)).toEqual([0, 1]);
});

it('keeps the zeros and quick add of saved foods that hold nothing', async () => {
  vi.spyOn(foods, 'recent').mockResolvedValue({ foods: [blank({ name: 'Spring Water' }), blank({ id: 2, name: 'Diet Coke', source: 'fatsecret' })] });
  go('/log?date=2026-04-01&meal=lunch');
  click('[data-tab="recent"]');
  await settle();
  for (const row of document.querySelectorAll('#tab-content .food-item')) {
    expect(row.textContent).not.toContain('not known');
    expect(row.querySelectorAll('button')).toHaveLength(1);
  }
  click('#tab-content .food-item');
  expect(find('#modal-food-name').textContent).toBe('Spring Water');
  expect(document.querySelector('.not-known-note')).toBeNull();
});

it('keeps quick add for a blank Food the user has logged, and says what it counts as', async () => {
  localStorage.setItem('guest_foods', JSON.stringify([blank(), blank({ id: 2, name: 'Rice drink' })]));
  await meals.log({ date: '2026-03-31', mealType: 'lunch', foodId: 1, servings: 1 });
  go('/log?date=2026-04-01&meal=lunch');
  click('[data-tab="recent"]');
  await settle();
  const rows = [...document.querySelectorAll('#tab-content .food-item')];
  const logged = rows.find(row => row.textContent!.includes('Oat drink'))!;
  const saved = rows.find(row => row.textContent!.includes('Rice drink'))!;
  expect(logged.textContent).toContain('Nutrition not known, counted as 0');
  expect(saved.textContent).not.toContain('counted as');
  expect([logged, saved].map(row => row.querySelectorAll('button').length)).toEqual([1, 0]);
  logged.querySelector('button')!.click();
  await settle();
  expect((await meals.getByDate('2026-04-01')).meals).toHaveLength(1);
});

it('the label form fills in calories only from a whole set of macros, and asks for them otherwise', async () => {
  vi.spyOn(foods, 'recent').mockResolvedValue({ foods: [blank()] });
  vi.spyOn(foods, 'barcode').mockRejectedValue(new NutritionNotKnownError(product));
  const create = vi.spyOn(foods, 'create');
  go('/log?date=2026-04-01&meal=lunch');
  await settle();
  click('#tab-content .food-item');
  await settle();
  const submit = () => find('#tab-content form').dispatchEvent(new Event('submit', { cancelable: true }));
  change('cf-carbs', '10');
  change('cf-protein', '2');
  expect(value('cf-cal')).toBe('');
  submit();
  await settle();
  expect(create).not.toHaveBeenCalled();
  change('cf-fat', '0');
  expect(value('cf-cal')).toBe('48');
  submit();
  await settle();
  expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ calories: 48, carbs_g: 10, protein_g: 2, fat_g: 0 }));
  expect(document.querySelector('.not-known-note')).toBeNull();
});

it('a recipe says which old ingredients have no known nutrition and that its total may be low', async () => {
  localStorage.setItem('guest_foods', JSON.stringify([blank(), blank({ id: 2, name: 'Water' })]));
  const { recipe } = await recipes.create({
    name: 'Porridge', totalServings: 1, ingredients: [{ foodId: 1, servings: 1 }, { foodId: 2, servings: 1 }],
  });
  go(`/recipes/${recipe.id}`);
  await settle();
  const rows = [...document.querySelectorAll('.ingredient-row')];
  expect(rows.map(row => row.textContent!.includes('Nutrition not known, counted as 0'))).toEqual([true, false]);
  expect(find('#recipe-totals').textContent).toContain('Some ingredient numbers are not known and count as 0');
  rows[0].querySelector<HTMLElement>('.btn-remove-ing')!.click();
  expect(find('#recipe-totals').textContent).not.toContain('not known');
});

it('says in the recipe list and before logging a recipe that an ingredient counts as 0', async () => {
  const note = "Some ingredients' nutrition is not known, counted as 0";
  localStorage.setItem('guest_foods', JSON.stringify([blank(), blank({ id: 2, name: 'Water' })]));
  await recipes.create({ name: 'Blank bowl', totalServings: 1, ingredients: [{ foodId: 1, servings: 1 }] });
  await recipes.create({ name: 'Water bowl', totalServings: 1, ingredients: [{ foodId: 2, servings: 1 }] });
  await recipes.create({ name: 'Manual bowl', totalServings: 1, manualCalories: 90, ingredients: [{ foodId: 1, servings: 1 }] });
  go('/log?date=2026-04-01&meal=lunch');
  click('[data-tab="recipes"]');
  await settle();
  const row = (name: string) => [...document.querySelectorAll<HTMLElement>('.recipe-item')].find(item => item.textContent!.includes(name))!;
  expect(['Blank bowl', 'Water bowl', 'Manual bowl'].map(name => row(name).textContent!.includes(note))).toEqual([true, false, false]);
  row('Blank bowl').click();
  expect(find('#food-detail-modal .not-known-note').textContent).toBe(note);
  click('#modal-close');
  row('Water bowl').click();
  expect(document.querySelector('#food-detail-modal .not-known-note')).toBeNull();
});
