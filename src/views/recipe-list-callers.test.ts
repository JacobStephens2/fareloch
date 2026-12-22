import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { foods, recipes, setToken } from '../api';
import { setGuestMode } from '../local-db';
import { navigate, route, startRouter } from '../router';
import { setState } from '../state';
import { deferred, food } from '../test/food-search-fixtures';
import { recipeSummary, signInAs } from '../test/recipe-fixtures';
import { change, click, go } from '../test/recipe-editor-fixtures';
import type { Recipe } from '../types';
import { recipeEditView, recipesView } from './recipes';
import { logFoodView } from './log-food';

const recipe: Recipe = {
  id: 7, user_id: 1, name: 'Recipe bowl', total_servings: 1, serving_unit: 'bowl',
  manual_calories: null, manual_carbs_g: null, manual_protein_g: null, manual_fat_g: null,
  ingredientCount: 0, perServing: { calories: 101, carbsG: 10.1, proteinG: 5.1, fatG: 4.1 },
};
let decode: (code: string) => void;
let signedInRecipes: Recipe[];
vi.mock('html5-qrcode', () => ({
  Html5Qrcode: class {
    start(_camera: unknown, _config: unknown, onDecode: (code: string) => void) {
      decode = onDecode;
      return Promise.resolve();
    }
    stop() { return Promise.resolve(); }
  },
}));

beforeAll(() => {
  document.body.innerHTML = '<div id="app"></div>';
  window.history.replaceState(null, '', '#/other');
  route('/recipes', recipesView);
  route('/recipes/:id', recipeEditView);
  route('/log', logFoodView);
  route('/other', () => ({ html: '<p>Other view</p>', init() {} }));
  startRouter();
});

beforeEach(() => {
  localStorage.clear();
  setGuestMode(false);
  setToken('recipe-list-token');
  signedInRecipes = [recipe];
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/recipes') return Response.json({ recipes: signedInRecipes });
    if (url === '/api/recipes/7') return Response.json({ recipe, ingredients: [] });
    if (url === '/api/foods/recent') return Response.json({ foods: [] });
    throw new Error(`Unexpected request: ${url}`);
  }));
});

afterEach(() => {
  go('/other');
  setState({ user: null });
  document.querySelectorAll('body > aside').forEach(el => el.remove());
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const settle = () => vi.advanceTimersByTimeAsync(0);
const displayedRecipeNames = () => [...document.querySelectorAll('.food-item-name')].map(el => el.textContent);

async function openRecipeList(kind: 'manage' | 'meal') {
  go(kind === 'manage' ? '/recipes' : '/log');
  if (kind === 'meal') click('[data-tab="recipes"]');
  await settle();
}

it.each(['manage', 'meal'] as const)('%s never offers a deleted Recipe from a pre-delete list read', async kind => {
  const userId = kind === 'manage' ? 173 : 174;
  signInAs(userId);
  const deleted = { ...recipe, user_id: userId };
  const other = { ...deleted, id: 8, name: 'Surviving bowl' };
  const write = deferred<Response>();
  const stale = deferred<Recipe[]>();
  const fresh = deferred<Recipe[]>();
  let deletedOnServer = false;
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
  const fetch = vi.fn(async (input: string, options: RequestInit) => {
    const path = input.split('?')[0];
    if (path === '/api/recipes/7' && options.method === 'DELETE') return write.promise;
    if (path === '/api/recipes/7') return Response.json({ recipe: deleted, ingredients: [] });
    if (path === '/api/recipes') return Response.json({ recipes: await (deletedOnServer ? fresh.promise : stale.promise) });
    if (path === '/api/foods/recent' || path === '/api/foods/entered') return Response.json({ foods: [] });
    throw new Error(`Unexpected request: ${input}`);
  });
  vi.stubGlobal('fetch', fetch);

  go('/recipes/7');
  await settle();
  expect(document.querySelector<HTMLInputElement>('#recipe-name')!.value).toBe(deleted.name);
  click('#delete-recipe');
  expect(confirm).toHaveBeenCalledWith('Delete this recipe?');
  expect(fetch.mock.calls.some(([, options]) => options.method === 'DELETE')).toBe(true);
  await openRecipeList(kind);
  expect(document.querySelector('.loading-spinner')?.textContent).toBe('Loading...');

  deletedOnServer = true;
  write.resolve(Response.json({ success: true, userId }));
  await settle();
  stale.resolve([deleted, other]);
  await settle();
  expect(displayedRecipeNames()).not.toContain(deleted.name);
  expect(document.querySelector(`[aria-label="Quick-log one serving of ${deleted.name}"]`)).toBeNull();

  fresh.resolve([other]);
  await settle();
  expect(displayedRecipeNames()).toEqual([other.name]);
  click('.recipe-item');
  if (kind === 'manage') expect(window.location.hash).toBe(`#/recipes/${other.id}`);
  else expect(document.querySelector('#modal-food-name')!.textContent).toBe(other.name);
});

it('a late read cannot change the departed Recipes list', async () => {
  const pending = deferred<Awaited<ReturnType<typeof recipes.list>>>();
  vi.spyOn(recipes, 'list').mockReturnValueOnce(pending.promise);
  go('/recipes');
  const old = document.querySelector('#recipe-list')!;
  const before = old.innerHTML;
  go('/other');
  pending.resolve({ recipes: [recipe] });
  await settle();
  expect(old.innerHTML).toBe(before);
  expect(window.location.hash).toBe('#/other');
});

it('a Recipes response after navigation cannot warm search or render', async () => {
  const userId = 90173;
  signInAs(userId);
  const oldRead = deferred<Response>();
  vi.stubGlobal('fetch', vi.fn().mockReturnValueOnce(oldRead.promise));
  go('/recipes');
  const oldList = document.querySelector('#recipe-list')!;
  expect(fetch).toHaveBeenCalledTimes(1);

  navigate('#/other');
  expect(window.location.hash).toBe('#/other');
  oldRead.resolve(Response.json({
    userId,
    recipes: [recipeSummary(41, userId, 'Departed Oats')],
  }));

  // Fetch and JSON continuations run before the browser's queued hashchange.
  for (let turn = 0; turn < 16; turn++) await Promise.resolve();
  expect(oldList.isConnected).toBe(true);
  expect({
    matches: recipes.savedMatches('departed').map(recipe => recipe.name),
    displayed: oldList.querySelector('.food-item-name')?.textContent,
  }).toEqual({ matches: [], displayed: undefined });
});

it('a retained departed Recipes row cannot navigate to its editor', async () => {
  go('/recipes');
  await settle();
  const old = document.querySelector<HTMLElement>('.food-item')!;
  go('/other');
  old.click();
  expect(window.location.hash).toBe('#/other');
});

it('the Log Food Recipes tab labels a zero-ingredient Ingredients recipe correctly', async () => {
  go('/log');
  click('[data-tab="recipes"]');
  await settle();
  expect(document.querySelector('.food-serving')!.textContent).toBe('0 ingredients · 1 bowl');
});

it('a retained Recipe-tab row reinserted after switching to Quick Add cannot open a modal', async () => {
  go('/log');
  click('[data-tab="recipes"]');
  await settle();
  const old = document.querySelector<HTMLElement>('.food-item')!;
  click('[data-tab="quick"]');
  document.querySelector('#tab-content')!.append(old);
  old.click();
  expect(document.querySelector('#food-detail-modal')!.classList.contains('hidden')).toBe(true);
});

it('a late failure cannot change a departed Recipes list or a later mount', async () => {
  const pending = deferred<Awaited<ReturnType<typeof recipes.list>>>();
  vi.spyOn(recipes, 'list').mockReturnValueOnce(pending.promise);
  go('/recipes');
  const old = document.querySelector('#recipe-list')!;
  const before = old.innerHTML;
  go('/recipes');
  await settle();
  const current = document.querySelector('#app')!.innerHTML;
  pending.reject(new Error('Old read failed'));
  await settle();
  expect(old.innerHTML).toBe(before);
  expect(document.querySelector('#app')!.innerHTML).toBe(current);
});

it('current Recipes rows and New Recipe navigate, while departed New Recipe controls stay inert after reinsertion', async () => {
  go('/recipes');
  await settle();
  click('.food-item');
  expect(window.location.hash).toBe('#/recipes/7');
  go('/recipes');
  const oldRoot = document.querySelector<HTMLElement>('#app .page')!;
  const newRecipe = oldRoot.querySelector<HTMLElement>('#new-recipe-btn')!;
  newRecipe.click();
  expect(window.location.hash).toBe('#/recipes/new');
  go('/other');
  document.querySelector('#app')!.append(oldRoot);
  newRecipe.click();
  expect(window.location.hash).toBe('#/other');
});

it.each(['manage', 'meal'] as const)('%s resolves and wires its own elements with matching IDs outside the router outlet', async kind => {
  const decoy = document.createElement('aside');
  decoy.innerHTML = kind === 'manage' ? recipesView().html : logFoodView().html;
  document.body.prepend(decoy);
  const before = decoy.innerHTML;
  go(kind === 'manage' ? '/recipes' : '/log');
  if (kind === 'meal') click('#app [data-tab="recipes"]');
  await settle();
  click('#app .food-item');
  if (kind === 'manage') expect(window.location.hash).toBe('#/recipes/7');
  else expect(document.querySelector('#app #modal-food-name')!.textContent).toBe('Recipe bowl');
  expect(decoy.innerHTML).toBe(before);
});

const replacements = ['quick', 'recent', 'custom', 'search', 'query', 'recipes', 'departure'] as const;
it.each(replacements.flatMap(replacement => (['success', 'failure'] as const).map(outcome => ({ replacement, outcome }))))(
  'Recipe read $outcome cannot overwrite $replacement', async ({ replacement, outcome }) => {
    const pending = deferred<Awaited<ReturnType<typeof recipes.list>>>();
    vi.spyOn(recipes, 'list').mockReturnValueOnce(pending.promise);
    go('/log');
    click('[data-tab="recipes"]');
    const old = document.querySelector('#tab-content')!.firstElementChild!;
    const before = old.innerHTML;
    if (replacement === 'query') change('food-search', 'apple');
    else if (replacement === 'departure') go('/other');
    else click(`[data-tab="${replacement}"]`);
    await settle();
    const current = document.querySelector('#app')!.innerHTML;
    if (outcome === 'success') pending.resolve({ recipes: [{ ...recipe, name: 'Obsolete recipe' }] });
    else pending.reject(new Error('Obsolete read'));
    await settle();
    expect(old.innerHTML).toBe(before);
    expect(document.querySelector('#app')!.innerHTML).toBe(current);
    if (replacement === 'recipes') expect(document.querySelector('.food-item-name')!.textContent).toBe('Recipe bowl');
  },
);

it('every Recipes selection gets a fresh child host; a retained old host stays inert inside the current tab', async () => {
  go('/log');
  click('[data-tab="recipes"]');
  await settle();
  const old = document.querySelector<HTMLElement>('#tab-content > .food-list')!;
  click('[data-tab="recipes"]');
  await settle();
  const current = document.querySelector('#tab-content > .food-list')!;
  expect(current).not.toBe(old);
  current.append(old);
  old.querySelector<HTMLElement>('.food-item')!.click();
  expect(document.querySelector('#food-detail-modal')!.classList.contains('hidden')).toBe(true);
  current.querySelector<HTMLElement>(':scope > .food-item')!.click();
  expect(document.querySelector('#modal-food-name')!.textContent).toBe('Recipe bowl');
});

it.each(['success', 'failure'] as const)('a late Recipe %s cannot overwrite pending barcode feedback', async outcome => {
  const pending = deferred<Awaited<ReturnType<typeof recipes.list>>>();
  const barcode = deferred<Awaited<ReturnType<typeof foods.barcode>>>();
  vi.spyOn(recipes, 'list').mockReturnValueOnce(pending.promise);
  vi.spyOn(foods, 'barcode').mockReturnValueOnce(barcode.promise);
  go('/log');
  click('[data-tab="recipes"]');
  const old = document.querySelector('#tab-content')!.firstElementChild!;
  const before = old.innerHTML;
  click('#scan-btn');
  await settle();
  decode('12345');
  await settle();
  expect(document.querySelector('#tab-content')!.textContent).toBe('Looking up barcode...');
  if (outcome === 'success') pending.resolve({ recipes: [recipe] });
  else pending.reject(new Error('Obsolete read'));
  await settle();
  expect(document.querySelector('#tab-content')!.textContent).toBe('Looking up barcode...');
  expect(old.innerHTML).toBe(before);
  barcode.resolve({ food: food('Scanned apple') });
  await settle();
  expect(document.querySelector('#tab-content')!.textContent).toBe('Found: Scanned apple');
});

it.each(['success', 'failure'] as const)('a late Recipe %s cannot overwrite completed barcode feedback', async outcome => {
  const pending = deferred<Awaited<ReturnType<typeof recipes.list>>>();
  vi.spyOn(recipes, 'list').mockReturnValueOnce(pending.promise);
  vi.spyOn(foods, 'barcode').mockRejectedValueOnce(new Error('Not found'));
  go('/log');
  click('[data-tab="recipes"]');
  click('#scan-btn');
  await settle();
  decode('12345');
  await settle();
  expect(document.querySelector('#tab-content')!.textContent).toBe('No product found for barcode 12345');
  if (outcome === 'success') pending.resolve({ recipes: [recipe] });
  else pending.reject(new Error('Obsolete read'));
  await settle();
  expect(document.querySelector('#tab-content')!.textContent).toBe('No product found for barcode 12345');
});

it('closing a modal and opening/closing the scanner leave a surviving Recipe list selectable', async () => {
  go('/log');
  click('[data-tab="recipes"]');
  await settle();
  const row = document.querySelector<HTMLElement>('.food-item')!;
  row.click();
  click('#modal-close');
  click('#scan-btn');
  await settle();
  click('#scanner-close');
  await settle();
  row.click();
  expect(document.querySelector('#food-detail-modal')!.classList.contains('hidden')).toBe(false);
  expect(document.querySelector('#modal-food-name')!.textContent).toBe('Recipe bowl');
});

it.each(['manage', 'meal'] as const)('guest %s reads real Recipe storage without network access', async kind => {
  setGuestMode(true);
  const network = vi.fn(() => { throw new Error('Guest list must not use the network'); });
  vi.stubGlobal('fetch', network);
  await recipes.create({
    name: 'Guest list recipe', totalServings: 2, servingUnit: 'bowl', ingredients: [],
    manualCalories: 202, manualCarbsG: 20.2, manualProteinG: 10.2, manualFatG: 8.2,
  });
  await openRecipeList(kind);
  expect(document.querySelector('.food-item-name')!.textContent).toBe('Guest list recipe');
  expect(document.querySelector('.chip-calories')!.textContent).toBe('101');
  expect(network).not.toHaveBeenCalled();
});

it.each(['manage', 'meal'] as const)('signed-in %s reads once with existing request credentials', async kind => {
  await openRecipeList(kind);
  const requests = vi.mocked(fetch).mock.calls.filter(([url]) => String(url) === '/api/recipes');
  expect(requests).toHaveLength(1);
  const [, options] = requests[0];
  expect(options?.credentials).toBe('include');
  expect(new Headers(options?.headers).get('Authorization')).toBe('Bearer recipe-list-token');
  expect(document.querySelector('.food-item-name')!.textContent).toBe('Recipe bowl');
});

it.each(['manage', 'meal'] as const)('signed-in %s opens newest first, with deterministic order for tied or missing dates', async kind => {
  signedInRecipes = [
    { ...recipe, id: 40, name: 'Apple crumble', created_at: '2026-11-12 12:00:00' },
    { ...recipe, id: 60, name: 'Bean soup', created_at: null },
    { ...recipe, id: 10, name: 'Corn salad', created_at: '2026-11-13 12:00:00' },
    { ...recipe, id: 50, name: 'Dumplings' },
    { ...recipe, id: 20, name: 'Zucchini pasta', created_at: '2026-11-13 12:00:00' },
  ];
  await openRecipeList(kind);
  expect(displayedRecipeNames()).toEqual([
    'Zucchini pasta', 'Corn salad', 'Apple crumble', 'Bean soup', 'Dumplings',
  ]);
});

it.each(['manage', 'meal'] as const)('guest %s orders legacy, edited and copied recipes by addition', async kind => {
  setGuestMode(true);
  localStorage.setItem('guest_recipes', JSON.stringify([
    { ...recipe, id: 10, user_id: 0, name: 'Apple crumble' },
    { ...recipe, id: 2, user_id: 0, name: 'Oat bowl', created_at: '2099-01-01T00:00:00Z' },
  ]));
  await recipes.create({ name: 'Zucchini pasta', totalServings: 2, ingredients: [] });
  await recipes.update(2, { name: 'Avocado oat bowl' });
  await recipes.copy(2);
  await openRecipeList(kind);
  expect(displayedRecipeNames()).toEqual([
    'Avocado oat bowl (Copy)', 'Zucchini pasta', 'Apple crumble', 'Avocado oat bowl',
  ]);
});

it('Recipes sorts by name, can switch back, and resets to Recently added on the next visit', async () => {
  signedInRecipes = [
    { ...recipe, id: 1, name: 'alma salad' },
    { ...recipe, id: 2, name: 'Bean soup' },
    { ...recipe, id: 3, name: 'Zucchini pasta' },
  ];
  const sortControl = () => [...document.querySelectorAll('label')]
    .find(label => label.textContent === 'Sort by')!.control as HTMLSelectElement;

  await openRecipeList('manage');
  expect(displayedRecipeNames()).toEqual(['Zucchini pasta', 'Bean soup', 'alma salad']);
  const sort = sortControl();
  function chooseSort(label: string) {
    sort.selectedIndex = [...sort.options].findIndex(option => option.textContent === label);
    expect(sort.options[sort.selectedIndex]?.textContent).toBe(label);
    sort.dispatchEvent(new Event('change', { bubbles: true }));
  }

  expect(sort.selectedOptions[0].textContent).toBe('Recently added');
  chooseSort('Name (A–Z)');
  expect(displayedRecipeNames()).toEqual(['alma salad', 'Bean soup', 'Zucchini pasta']);
  chooseSort('Recently added');
  expect(displayedRecipeNames()).toEqual(['Zucchini pasta', 'Bean soup', 'alma salad']);
  chooseSort('Name (A–Z)');
  go('/other');
  await openRecipeList('manage');
  expect(displayedRecipeNames()).toEqual(['Zucchini pasta', 'Bean soup', 'alma salad']);
  expect(sortControl().selectedOptions[0].textContent).toBe('Recently added');
});
