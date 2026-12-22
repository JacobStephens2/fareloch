import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { foods, meals, recipes, setToken } from '../api';
import { setGuestMode } from '../local-db';
import { route, startRouter } from '../router';
import { setState, state } from '../state';
import type { Recipe } from '../types';
import { deferred, externalFood, food } from '../test/food-search-fixtures';
import { change, click, go } from '../test/recipe-editor-fixtures';
import { recipeSummary, signInAs } from '../test/recipe-fixtures';
import { logFoodView } from './log-food';
import { dashboardView } from './dashboard';

beforeAll(() => {
  document.body.innerHTML = '<div id="app"></div>';
  window.history.replaceState(null, '', '#/other');
  route('/log', logFoodView);
  route('/', dashboardView);
  route('/other', () => ({ html: '<p>Other screen</p>', init() {} }));
  startRouter();
});

beforeEach(() => {
  localStorage.clear();
  setGuestMode(true);
  vi.useFakeTimers();
});

afterEach(() => {
  go('/other');
  setState({ user: null });
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const settle = () => vi.advanceTimersByTimeAsync(0);

const searchRecipeNames = () => Array.from(
  document.querySelectorAll('#tab-content .recipe-item .food-item-name'), row => row.textContent,
);

it('focuses Search foods when entering Log Food', () => {
  go('/log?date=2026-04-01&meal=lunch');
  expect(document.activeElement?.id).toBe('food-search');
});

it('finds a never-logged Guest Recipe by partial name and logs it while Food search is pending', async () => {
  const { recipe } = await recipes.create({
    name: 'Anabolic Oats', totalServings: 2, servingUnit: 'bowl', ingredients: [], manualCalories: 560,
  });
  const online = deferred<Response>();
  const fetch = vi.fn(() => online.promise);
  vi.stubGlobal('fetch', fetch);
  go('/log?date=2026-04-01&meal=lunch');
  change('food-search', '  BoLiC  ');
  expect(fetch).not.toHaveBeenCalled();
  const host = document.querySelector('#tab-content')!;
  expect(host.querySelector('h4')?.textContent).toBe('Recipes');
  expect(host.querySelector('.food-item-name')?.textContent).toBe('Anabolic Oats');

  await vi.advanceTimersByTimeAsync(400);
  expect(fetch).toHaveBeenCalled();
  click('#tab-content .recipe-item');
  expect(document.querySelector('#modal-food-name')?.textContent).toBe('Anabolic Oats');
  change('servings-input', '1.5');
  click('#add-food-btn');
  await settle();
  expect((await meals.getByDate('2026-04-01')).meals).toEqual([
    expect.objectContaining({ meal_type: 'lunch', recipe_id: recipe.id, servings: 1.5, calories: 420 }),
  ]);
  expect(document.querySelector('#log-food-count')?.textContent).toBe('1 entry added');

  online.reject(new Error('Food search is unavailable'));
  await settle();
  expect(host.querySelector('.food-item-name')?.textContent).toBe('Anabolic Oats');
  click('#tab-content .recipe-item');
  expect(document.querySelector('#food-detail-modal')?.classList.contains('hidden')).toBe(false);
});

it('publishes cold signed-in Recipe matches and keeps warmed matches available only to their account', async () => {
  const coldList = deferred<Response>();
  const obsoleteList = deferred<Response>();
  const otherList = deferred<Response>();
  const online = deferred<Response>();
  let accountList = coldList.promise;
  vi.stubGlobal('fetch', vi.fn(async (url: string, options: RequestInit) => {
    if (url === '/api/recipes') {
      const token = new Headers(options.headers).get('Authorization');
      return token === 'Bearer account-71' ? accountList : otherList.promise;
    }
    if (url === '/api/foods/recent' || url === '/api/foods/entered') return Response.json({ foods: [] });
    if (url.startsWith('/api/foods/search?')) return online.promise;
    throw new Error(`Unexpected request: ${url}`);
  }));
  const search = () => {
    go('/log?date=2026-04-01&meal=lunch');
    change('food-search', 'OATS');
  };
  signInAs(71);
  search();
  await vi.advanceTimersByTimeAsync(400);
  expect(searchRecipeNames()).toEqual([]);
  coldList.resolve(Response.json({ recipes: [recipeSummary(7, 71, 'Private Oats')] }));
  await settle();
  expect(searchRecipeNames()).toEqual(['Private Oats']);

  accountList = obsoleteList.promise;
  go('/other');
  search();
  expect(searchRecipeNames()).toEqual(['Private Oats']);
  const departed = document.querySelector('#tab-content')!;
  go('/other');
  signInAs(72);
  search();
  expect(searchRecipeNames()).toEqual([]);
  obsoleteList.resolve(Response.json({ recipes: [recipeSummary(7, 71, 'Obsolete Private Oats')] }));
  otherList.resolve(Response.json({ recipes: [recipeSummary(8, 72, 'Other Oats')] }));
  await settle();
  expect(searchRecipeNames()).toEqual(['Other Oats']);
  expect(departed.textContent).not.toContain('Obsolete Private Oats');
});

it('shows signed-in Recipe saves and removes deleted matches before another Recipe list returns', async () => {
  const list = deferred<Response>();
  const updatedList = deferred<Recipe[]>();
  const created = recipeSummary(7, 73, 'Anabolic Oats');
  const renamed = { ...created, name: 'Blueberry Oats' };
  const copied = { ...renamed, id: 8, name: 'Blueberry Oats (Copy)' };
  const unrelated = recipeSummary(9, 73, 'Maple Oats');
  signInAs(73);
  vi.stubGlobal('fetch', vi.fn(async (input: string, options: RequestInit) => {
    const url = input.split('?')[0];
    if (url === '/api/recipes' && options.method === 'POST') return Response.json({ recipe: { id: 7 }, summary: created });
    if (url === '/api/recipes/7' && options.method === 'PUT') return Response.json({ success: true, summary: renamed });
    if (url === '/api/recipes/7/copy') return Response.json({ recipe: { id: 8 }, summary: copied });
    if (url === '/api/recipes/7' && options.method === 'DELETE') return Response.json({ success: true, userId: 73 });
    if (url === '/api/recipes') return options.signal ? list.promise : Response.json({ recipes: await updatedList.promise });
    if (url === '/api/foods/recent' || url === '/api/foods/entered') return Response.json({ foods: [] });
    throw new Error(`Unexpected request: ${input}`);
  }));
  go('/log?date=2026-04-01&meal=lunch');
  change('food-search', 'oats');
  await recipes.create({ name: 'Anabolic Oats', totalServings: 2, ingredients: [], manualCalories: 560 });
  expect(searchRecipeNames()).toEqual(['Anabolic Oats']);
  await recipes.update(7, { name: 'Blueberry Oats' });
  expect(searchRecipeNames()).toEqual(['Blueberry Oats']);
  await recipes.copy(7);
  expect(searchRecipeNames().sort()).toEqual(['Blueberry Oats', 'Blueberry Oats (Copy)']);
  await recipes.delete(7);
  expect(searchRecipeNames()).toEqual(['Blueberry Oats (Copy)']);

  list.resolve(Response.json({ recipes: [] }));
  await settle();
  expect(searchRecipeNames()).toEqual(['Blueberry Oats (Copy)']);
  updatedList.resolve([copied, unrelated]);
  await settle();
  expect(searchRecipeNames()).toEqual(['Blueberry Oats (Copy)', 'Maple Oats']);
});

it('stops publishing to an open Log Food search after its captured token changes', async () => {
  signInAs(177);
  const warm = deferred<Response>();
  const next = recipeSummary(7, 177, 'Current Oats');
  const original = recipeSummary(7, 177, 'Original Oats');
  vi.stubGlobal('fetch', vi.fn(async (url: string, options: RequestInit) => {
    if (url === '/api/recipes') return options.signal ? warm.promise : Response.json({ recipes: [next] });
    if (url === '/api/foods/recent' || url === '/api/foods/entered') return Response.json({ foods: [] });
    if (url.startsWith('/api/foods/search?')) return Response.json({ foods: [], external: [] });
    throw new Error(`Unexpected request: ${url}`);
  }));
  go('/log');
  change('food-search', 'oats');
  warm.resolve(Response.json({ recipes: [original] }));
  await vi.advanceTimersByTimeAsync(400);
  expect(searchRecipeNames()).toEqual(['Original Oats']);

  setToken('replacement-token');
  expect(await recipes.list()).toEqual({ recipes: [next] });
  expect(searchRecipeNames()).toEqual(['Original Oats']);
  go('/other');
  go('/log');
  change('food-search', 'oats');
  expect(searchRecipeNames()).toEqual(['Current Oats']);
});

it('ignores a Recipe list response after switching back to Search', async () => {
  signInAs(174);
  const searchList = deferred<Response>();
  const retiredList = deferred<Response>();
  let listCalls = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/recipes') return listCalls++ === 0 ? searchList.promise : retiredList.promise;
    if (url === '/api/foods/recent' || url === '/api/foods/entered') return Response.json({ foods: [] });
    throw new Error('Unexpected request: ' + url);
  }));
  go('/log?date=2026-04-01&meal=lunch');
  click('[data-tab="recipes"]');
  change('food-search', 'oats');
  retiredList.resolve(Response.json({ userId: 174, recipes: [recipeSummary(7, 174, 'Retired Oats')] }));
  await settle();
  expect(searchRecipeNames()).toEqual([]);
  searchList.resolve(Response.json({ userId: 174, recipes: [recipeSummary(7, 174, 'Current Oats')] }));
  await settle();
  expect(searchRecipeNames()).toEqual(['Current Oats']);
});

it('does not restore a deleted Recipe when an earlier rename response arrives late', async () => {
  signInAs(175);
  const rename = deferred<Response>();
  const pendingList = deferred<Response>();
  const original = recipeSummary(7, 175, 'Anabolic Oats');
  let listCalls = 0;
  vi.stubGlobal('fetch', vi.fn(async (input: string, options: RequestInit) => {
    const url = input.split('?')[0];
    if (url === '/api/recipes/7' && options.method === 'PUT') return rename.promise;
    if (url === '/api/recipes/7' && options.method === 'DELETE') return Response.json({ success: true, userId: 175 });
    if (url === '/api/recipes') return listCalls++ === 0
      ? Response.json({ userId: 175, recipes: [original] }) : pendingList.promise;
    if (url === '/api/foods/recent' || url === '/api/foods/entered') return Response.json({ foods: [] });
    throw new Error('Unexpected request: ' + input);
  }));
  go('/log?date=2026-04-01&meal=lunch');
  change('food-search', 'oats');
  await settle();
  expect(searchRecipeNames()).toEqual(['Anabolic Oats']);
  const pendingRename = recipes.update(7, { name: 'Blueberry Oats' });
  await recipes.delete(7);
  expect(searchRecipeNames()).toEqual([]);
  rename.resolve(Response.json({ success: true, summary: { ...original, name: 'Blueberry Oats' } }));
  await pendingRename;
  expect(searchRecipeNames()).toEqual([]);
});

it('keeps a warmed signed-in Recipe tab usable when the list network request fails', async () => {
  signInAs(176);
  let offline = false;
  const saved = recipeSummary(7, 176, 'Anabolic Oats');
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/recipes') {
      if (offline) throw new TypeError('Failed to fetch');
      return Response.json({ userId: 176, recipes: [saved] });
    }
    if (url === '/api/foods/recent' || url === '/api/foods/entered') return Response.json({ foods: [] });
    throw new Error('Unexpected request: ' + url);
  }));
  go('/log?date=2026-04-01&meal=lunch');
  click('[data-tab="recipes"]');
  await settle();
  expect(searchRecipeNames()).toEqual(['Anabolic Oats']);
  expect(recipes.savedMatches('oats')).toEqual([saved]);

  offline = true;
  click('[data-tab="search"]');
  click('[data-tab="recipes"]');
  await settle();
  expect(searchRecipeNames()).toEqual(['Anabolic Oats']);
});

it('shows Guest Entered Foods before searching online and keeps Saved and External Results below', async () => {
  const entered = (await foods.create({ ...food('Rolled oats'), brand: 'Morning Mill' })).food;
  const saved = (await foods.create({ ...food('Steel-cut oats'), brand: 'Mill Pantry' })).food;
  for (const date of ['2024-01-01', '2026-04-01']) {
    await meals.log({ date, mealType: 'breakfast', foodId: entered.id });
  }
  await meals.quickLog({ date: '2026-04-01', mealType: 'breakfast', name: 'Millet toast' });
  const online = deferred<Response>();
  const fetch = vi.fn(() => online.promise);
  vi.stubGlobal('fetch', fetch);
  go('/log?date=2026-04-01&meal=lunch');
  change('food-search', '  MILL  ');
  const host = document.querySelector('#tab-content')!;
  const headings = () => Array.from(host.querySelectorAll('h4'), heading => heading.textContent);
  const names = () => Array.from(host.querySelectorAll('.food-item-name'), row => row.textContent);
  expect(fetch).not.toHaveBeenCalled();
  expect(headings()).toEqual(['Entered Foods']);
  expect(names()).toEqual([entered.name]);

  await vi.advanceTimersByTimeAsync(400);
  expect(names()).toEqual([entered.name, saved.name]);
  online.resolve(Response.json({ foods: [], external: [externalFood('Millet flakes')] }));
  await settle();
  expect(headings()).toEqual(['Entered Foods', 'Saved Foods', 'External Results']);
  expect(names()).toEqual([entered.name, saved.name, 'Millet flakes']);
});

it('uses warmed Entered Foods on a later visit with both online searches blocked and keeps accounts separate', async () => {
  const oats = { ...food('Older rolled oats'), brand: 'Morning Mill', user_id: 42, id: 4 };
  const rye = { ...food('New account rye'), brand: 'Morning Mill', user_id: 43, id: 5 };
  let allowHistory = true;
  const online = deferred<Response>();
  const fetch = vi.fn(async (url: string, options: RequestInit) => {
    if (url === '/api/foods/entered' && allowHistory) {
      const isOwner = new Headers(options.headers).get('Authorization') === 'Bearer account-42';
      return Response.json({ userId: isOwner ? 42 : 43, foods: [isOwner ? oats : rye] });
    }
    if (url === '/api/foods/recent') return Response.json({ foods: [] });
    if (url.startsWith('/api/foods/search?')) return online.promise;
    throw new Error('Network unavailable');
  });
  vi.stubGlobal('fetch', fetch);
  const visit = () => go('/log?date=2026-04-01&meal=lunch');
  const findMatch = () => change('food-search', 'MORNING');
  const rows = () => Array.from(document.querySelectorAll('#tab-content .food-item-name'), row => row.textContent);

  signInAs(42);
  visit();
  await settle();
  go('/other');
  allowHistory = false;
  const searched = () => fetch.mock.calls.filter(([url]) => url.startsWith('/api/foods/search?')).map(([url]) => url);
  visit();
  findMatch();
  expect(rows()).toEqual([oats.name]);
  expect(searched()).toEqual([]);
  await vi.advanceTimersByTimeAsync(400);
  expect(searched()).toEqual(['/api/foods/search?q=MORNING&savedOnly=true', '/api/foods/search?q=MORNING']);
  expect(rows()).toEqual([oats.name]);
  click('#tab-content .food-item');
  expect(document.querySelector('#modal-food-name')!.textContent).toBe(oats.name);
  expect(document.querySelector('#modal-body')!.textContent).toContain('cup');
  expect(document.querySelector('#modal-body')!.textContent).toContain('100');
  click('#modal-close');
  online.reject(new Error('Network unavailable'));
  await settle();
  expect(rows()).toEqual([oats.name]);
  expect(document.querySelector('#tab-content .form-error')!.textContent).toBe('Search failed');

  go('/other');
  signInAs(43);
  allowHistory = true;
  visit();
  findMatch();
  expect(rows()).toEqual([]);
  await settle();
  expect(rows()).toEqual([rye.name]);
  go('/other');
  signInAs(42);
  allowHistory = false;
  visit();
  findMatch();
  expect(rows()).toEqual([oats.name]);
});

it('refreshes signed-in Entered Foods after Meal changes and ignores an older history response', async () => {
  signInAs(44);
  const first = { ...food('Oat flakes'), user_id: 44, id: 7 };
  const second = { ...food('Oat milk'), user_id: 44, id: 8 };
  const write = deferred<Response>();
  const olderHistory = deferred<Response>();
  const history = vi.fn()
    .mockResolvedValueOnce(Response.json({ userId: 44, foods: [first] }))
    .mockReturnValueOnce(olderHistory.promise)
    .mockResolvedValueOnce(Response.json({ userId: 44, foods: [second] }));
  vi.stubGlobal('fetch', (url: string) => {
    if (url === '/api/foods/entered') return history();
    if (url === '/api/foods/recent') return Promise.resolve(Response.json({ foods: [] }));
    if (url === '/api/meals') return write.promise;
    if (url === '/api/meals/4') return Promise.resolve(Response.json({ success: true }));
    throw new Error(`Unexpected request: ${url}`);
  });
  go('/log?date=2026-04-01&meal=lunch');
  await settle();
  change('food-search', 'oat');
  const rows = () => Array.from(document.querySelectorAll('#tab-content .food-item-name'), row => row.textContent);
  expect(rows()).toEqual([first.name]);

  const adding = meals.log({ date: '2026-04-01', mealType: 'lunch', foodId: second.id });
  expect(history).toHaveBeenCalledTimes(1);
  write.resolve(Response.json({ meal: { id: 5 } }));
  await adding;
  expect(history).toHaveBeenCalledTimes(2);
  await meals.delete(4);
  await settle();
  expect(rows()).toEqual([second.name]);
  olderHistory.resolve(Response.json({ userId: 44, foods: [first, second] }));
  await settle();
  expect(rows()).toEqual([second.name]);
});

it('retains an available history response when a newer refresh fails', async () => {
  signInAs(45);
  const oats = { ...food('Rolled oats'), user_id: 45, id: 9 };
  const afterFoodLog = deferred<Response>();
  const history = vi.fn()
    .mockResolvedValueOnce(Response.json({ userId: 45, foods: [] }))
    .mockReturnValueOnce(afterFoodLog.promise)
    .mockResolvedValueOnce(Response.json({ error: 'Unavailable' }, { status: 503 }));
  vi.stubGlobal('fetch', (url: string) => {
    if (url === '/api/foods/entered') return history();
    if (url === '/api/foods/recent') return Promise.resolve(Response.json({ foods: [] }));
    if (url === '/api/meals' || url === '/api/meals/quick') {
      return Promise.resolve(Response.json({ meal: { id: 19 } }));
    }
    throw new Error(`Unexpected request: ${url}`);
  });

  go('/log?date=2026-04-01&meal=lunch');
  await settle();
  change('food-search', 'oat');
  await meals.log({ date: '2026-04-01', mealType: 'lunch', foodId: oats.id });
  await meals.quickLog({ date: '2026-04-01', mealType: 'lunch', name: 'Leftovers' });
  await settle();
  expect(history).toHaveBeenCalledTimes(3);

  afterFoodLog.resolve(Response.json({ userId: 45, foods: [oats] }));
  await settle();
  expect(document.querySelector('#tab-content .food-item-name')?.textContent).toBe(oats.name);
});

it('Done reports a rejected pending quick-log', async () => {
  setGuestMode(false);
  const pending = deferred<Response>();
  const saved = food('HTTP apple');
  vi.stubGlobal('fetch', (url: string) => {
    if (url === '/api/foods/recent') return Promise.resolve(Response.json({ foods: [saved] }));
    if (url === '/api/meals') return pending.promise;
    return Promise.resolve(Response.json({ meals: [], checks: [], workout: false }));
  });
  go('/log?date=2026-04-01&meal=lunch');
  click('[data-tab="recent"]');
  await settle();
  click('[aria-label="Quick-log one serving of HTTP apple"]');
  click('#log-food-done');
  expect(window.location.hash).toBe('#/log?date=2026-04-01&meal=lunch');
  pending.resolve(Response.json({ error: 'Unavailable' }, { status: 503 }));
  await settle();
  expect(window.location.hash).toBe('#/');
  expect(document.body.textContent).toMatch(/could not add HTTP apple/i);
});

it('Done keeps a valid Dashboard date after an invalid Log Food route', async () => {
  go('/log?date=invalid&meal=lunch');
  click('#log-food-done');
  await settle();
  expect(window.location.hash).toBe('#/');
  expect(document.querySelector('#date-sub')!.textContent).not.toBe('Invalid Date');
  click('#date-prev');
  expect(document.querySelector('#date-sub')!.textContent).not.toBe('Invalid Date');
});

it('Done does not report a quick-log that succeeded on retry', async () => {
  setGuestMode(false);
  const apple = { ...food('HTTP apple'), id: 1 };
  const banana = { ...food('HTTP banana'), id: 2 };
  const firstApple = deferred<Response>();
  const pendingBanana = deferred<Response>();
  let appleAttempts = 0;
  vi.stubGlobal('fetch', (url: string, options?: RequestInit) => {
    if (url === '/api/foods/recent') return Promise.resolve(Response.json({ foods: [apple, banana] }));
    if (url === '/api/meals') {
      const { foodId } = JSON.parse(String(options?.body));
      if (foodId === banana.id) return pendingBanana.promise;
      if (++appleAttempts === 1) return firstApple.promise;
      return Promise.resolve(Response.json({ meal: { id: 17 } }));
    }
    return Promise.resolve(Response.json({ meals: [], checks: [], workout: false }));
  });
  go('/log?date=2026-04-01&meal=lunch');
  click('[data-tab="recent"]');
  await settle();
  const addApple = () => click('[aria-label="Quick-log one serving of HTTP apple"]');
  addApple();
  click('[aria-label="Quick-log one serving of HTTP banana"]');
  click('#log-food-done');
  firstApple.resolve(Response.json({ error: 'Unavailable' }, { status: 503 }));
  await settle();
  addApple();
  await settle();
  expect(document.querySelector('#quick-log-feedback')!.textContent).toContain('Added HTTP apple');
  pendingBanana.resolve(Response.json({ meal: { id: 18 } }));
  await settle();
  expect(window.location.hash).toBe('#/');
  expect(document.body.textContent).not.toMatch(/could not add HTTP apple/i);
});

it('signed-in quick-log sends one authenticated default-serving write while the same Food is pending', async () => {
  setGuestMode(false);
  setToken('quick-log-token');
  const first = deferred<Response>();
  const saved = food('HTTP apple');
  const write = vi.fn()
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce(Response.json({ meal: { id: 17 } }));
  vi.stubGlobal('fetch', (url: string, options: RequestInit) => {
    if (url === '/api/meals') return write(url, options);
    if (url === '/api/foods/recent' || url === '/api/foods/custom') return Promise.resolve(Response.json({ foods: [saved] }));
    throw new Error(`Unexpected request: ${url}`);
  });
  const quickLog = () => click('button[aria-label="Quick-log one serving of HTTP apple"]');
  const summary = () => document.querySelector('[role="status"]')!.textContent;
  go('/log?date=2026-04-01&meal=lunch');
  click('[data-tab="recent"]');
  await settle();
  quickLog();
  quickLog();
  click('[data-tab="custom"]');
  await settle();
  quickLog();
  expect(write).toHaveBeenCalledExactlyOnceWith('/api/meals', expect.objectContaining({
    method: 'POST', credentials: 'include',
    headers: expect.objectContaining({ Authorization: 'Bearer quick-log-token' }),
    body: JSON.stringify({ date: '2026-04-01', mealType: 'lunch', foodId: saved.id, servings: 1 }),
  }));
  expect(document.querySelector('#food-detail-modal')!.classList.contains('hidden')).toBe(true);
  first.resolve(Response.json({ error: 'Unavailable' }, { status: 503 }));
  await settle();
  expect(summary()).toContain('0 entries added');
  expect(summary()).toContain('retry');
  quickLog();
  await settle();
  expect(write).toHaveBeenCalledTimes(2);
  expect(summary()).toContain('1 entry added');
  expect(summary()).toContain('Added HTTP apple');
});

it('Guest meal adds stay mounted and Done waits for all writes before showing the selected date', async () => {
  const date = '2026-04-01';
  state.selectedDate = '2026-04-02';
  const network = vi.fn((url: string) => {
    if (url === '/api/foods/search?q=Guest%20apple') return Promise.resolve(Response.json({ foods: [], external: [] }));
    throw new Error(`Unexpected Guest request: ${url}`);
  });
  vi.stubGlobal('fetch', network);
  await foods.create(food('Guest apple'));
  const { recipe } = await recipes.create({
    name: 'Guest bowl', totalServings: 2, ingredients: [], manualCalories: 200,
  });
  const recipeWrite = deferred<void>();
  const quickWrite = deferred<void>();
  const log = meals.log;
  const quickLog = meals.quickLog;
  vi.spyOn(meals, 'log').mockImplementation(async data => {
    const result = await log(data);
    if (data.recipeId === recipe.id) await recipeWrite.promise;
    return result;
  });
  vi.spyOn(meals, 'quickLog').mockImplementation(async data => {
    const result = await quickLog(data);
    await quickWrite.promise;
    return result;
  });

  const path = `#/log?date=${date}&meal=lunch`;
  go(path.slice(1));
  const session = document.querySelector('.log-page');
  const summary = () => document.querySelector('[role="status"]')!.textContent;
  const submit = (selector: string) => document.querySelector(selector)!.dispatchEvent(new Event('submit', { cancelable: true }));
  change('food-search', 'Guest apple');
  await vi.advanceTimersByTimeAsync(400);
  expect(document.querySelector('#tab-content button[aria-label^="Quick-log"]')).toBeNull();
  click('.food-item');
  change('servings-input', '2');
  click('#add-food-btn');
  await settle();
  expect(summary()).toContain('1 entry added');
  expect(document.querySelector('#food-detail-modal')!.classList.contains('hidden')).toBe(true);

  click('[data-tab="custom"]');
  await settle();
  click('#create-food-btn');
  change('cf-name', 'Packed orange');
  change('cf-carbs', '14');
  submit('#create-food-form');
  await settle();
  expect(summary()).toContain('1 entry added');
  expect(document.querySelector('#modal-food-name')!.textContent).toBe('Packed orange');
  click('#add-food-btn');
  await settle();
  expect(summary()).toContain('2 entries added');
  expect(document.querySelector('#create-food-btn')).not.toBeNull();
  expect(document.querySelector('#tab-content')!.textContent).toContain('Packed orange');

  click('[data-tab="recipes"]');
  await settle();
  click('button[aria-label="Quick-log one serving of Guest bowl"]');
  expect(document.querySelector('#food-detail-modal')!.classList.contains('hidden')).toBe(true);
  click('[data-tab="quick"]');
  change('quick-name', 'Milk');
  change('quick-cal', '120');
  submit('#quick-form');
  click('#log-food-done');
  expect(window.location.hash).toBe(path);
  quickWrite.resolve();
  await settle();
  expect(window.location.hash).toBe(path);
  expect(document.querySelector('.log-page')).toBe(session);
  expect(summary()).toContain('3 entries added');
  recipeWrite.resolve();
  await settle();

  expect(window.location.hash).toBe('#/');
  const lunch = document.querySelector('.btn-add-meal[data-meal-type="lunch"]')!;
  expect(lunch.getAttribute('data-date')).toBe(date);
  expect(Array.from(lunch.closest('.meal-section')!.querySelectorAll('.meal-item-name'), item => item.textContent))
    .toEqual(['2x Guest apple', 'Packed orange', 'Guest bowl', 'Milk']);
  const { meals: entries } = await meals.getByDate(date);
  expect(entries.find(entry => entry.recipe_id === recipe.id)).toMatchObject({ servings: 1, calories: 100 });
  expect(network).toHaveBeenCalledExactlyOnceWith('/api/foods/search?q=Guest%20apple', expect.anything());
});

it('replacing Recipe A with B permanently retires A Add without touching B or persisting A', async () => {
  for (const name of ['Recipe A', 'Recipe B']) await recipes.create({
    name, totalServings: 1, ingredients: [], manualCalories: 100,
  });
  go('/log?date=2026-04-01&meal=dinner');
  click('[data-tab="recipes"]');
  await settle();
  const rows = [...document.querySelectorAll<HTMLElement>('.food-item')];
  rows.find(row => row.textContent!.includes('Recipe A'))!.click();
  change('servings-input', '3');
  const oldAdd = document.querySelector<HTMLButtonElement>('#add-food-btn')!;
  rows.find(row => row.textContent!.includes('Recipe B'))!.click();
  const modal = document.querySelector('#food-detail-modal')!;
  const currentAdd = modal.querySelector<HTMLButtonElement>('#add-food-btn')!;
  modal.append(oldAdd);
  const before = modal.outerHTML;
  oldAdd.click();
  expect(modal.outerHTML).toBe(before);
  expect(currentAdd.disabled).toBe(false);
  expect((await meals.getByDate('2026-04-01')).meals).toHaveLength(0);
});

it.each(['recent', 'custom'] as const)('guest explicit %s reads saved Foods and selects without network access', async tab => {
  const network = vi.fn(() => { throw new Error('Guest saved reads must stay local'); });
  vi.stubGlobal('fetch', network);
  const { food: saved } = await foods.create(food('Guest saved apple'));
  go('/log');
  click(`[data-tab="${tab}"]`);
  await settle();
  expect(document.querySelector('#tab-content .food-item-name')!.textContent).toBe('Guest saved apple');
  expect(document.querySelector('#tab-content .loading-spinner, #tab-content .food-source')).toBeNull();
  click('#tab-content .food-item');
  expect(document.querySelector('#modal-food-name')!.textContent).toBe(saved.name);
  expect(network).not.toHaveBeenCalled();
});

it.each(['recent', 'custom'] as const)('signed-in explicit %s uses its existing authenticated read adapter', async tab => {
  setGuestMode(false);
  setToken('saved-read-token');
  const network = vi.fn(async (url: string) => {
    if (url === '/api/foods/recent') return Response.json({ foods: [food('HTTP recent')] });
    if (url === '/api/foods/custom') return Response.json({ foods: [food('HTTP custom')] });
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', network);
  go('/log');
  await settle();
  network.mockClear();
  click(`[data-tab="${tab}"]`);
  await settle();
  expect(network).toHaveBeenCalledExactlyOnceWith(`/api/foods/${tab}`, expect.objectContaining({
    credentials: 'include', headers: expect.objectContaining({ Authorization: 'Bearer saved-read-token' }),
  }));
  expect(document.querySelector('#tab-content .food-item-name')!.textContent).toBe(`HTTP ${tab}`);
  click('#tab-content .food-item');
  expect(document.querySelector('#modal-food-name')!.textContent).toBe(`HTTP ${tab}`);
});

it.each((['food', 'recipe', 'quick'] as const).flatMap(kind =>
  (['route', 'raw ancestor'] as const).map(departure => ({ kind, departure }))))(
  'guest $kind logging preserves captured values when its write settles after $departure departure', async ({ kind, departure }) => {
  const network = vi.fn();
  vi.stubGlobal('fetch', network);
  const { food: saved } = await foods.create(food('Guest apple'));
  const { recipe } = await recipes.create({
    name: 'Guest recipe', totalServings: 2, servingUnit: 'bowl',
    ingredients: [{ foodId: saved.id, servings: 2, qty: 1, unitLabel: 'cup' }],
  });
  const wait = deferred<void>();
  // The real local write runs immediately; only delivery of its result is delayed.
  const operation = kind === 'quick' ? meals.quickLog : meals.log;
  const delayed = vi.spyOn(meals, kind === 'quick' ? 'quickLog' : 'log').mockImplementation(async data => {
    const result = await operation(data);
    await wait.promise;
    return result;
  });
  go('/log?date=2026-04-01&meal=dinner');
  await settle();
  if (kind === 'quick') {
    click('[data-tab="quick"]');
    change('quick-name', 'Guest snack');
    change('quick-carbs', '10');
    change('quick-protein', '5');
    change('quick-fat', '4');
    change('quick-cal', '123');
    document.querySelector('#quick-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  } else {
    click(kind === 'food' ? '[data-tab="custom"]' : '[data-tab="recipes"]');
    await settle();
    click('.food-item');
    change('servings-input', '2');
    if (kind === 'food') {
      const select = document.querySelector<HTMLSelectElement>('#unit-select')!;
      select.value = '0';
      select.dispatchEvent(new Event('change'));
    }
    click('#add-food-btn');
  }
  if (departure === 'route') go('/log?date=2026-05-02&meal=breakfast');
  else {
    const ancestor = document.querySelector('#app')!;
    ancestor.remove();
    document.body.append(ancestor);
  }
  await settle();
  const current = document.querySelector('#app')!.innerHTML;
  wait.resolve();
  await settle();
  expect(delayed).toHaveBeenCalledTimes(1);
  expect(document.querySelector('#app')!.innerHTML).toBe(current);
  expect(window.location.hash).toBe(departure === 'route'
    ? '#/log?date=2026-05-02&meal=breakfast' : '#/log?date=2026-04-01&meal=dinner');
  const logged = (await meals.getByDate('2026-04-01')).meals;
  expect(logged).toHaveLength(1);
  expect(logged[0]).toMatchObject({ date: '2026-04-01', meal_type: 'dinner', ...(
    kind === 'food' ? {
      food_id: saved.id, recipe_id: null, servings: 4, unit_label: 'cup', unit_scale: 2,
      calories: 400, carbs_g: 40, protein_g: 20, fat_g: 16,
    } : kind === 'recipe' ? {
      food_id: null, recipe_id: recipe.id, servings: 2, calories: 200, carbs_g: 20, protein_g: 10, fat_g: 8,
    } : {
      food_id: null, recipe_id: null, note: 'Guest snack', servings: 1,
      calories: 123, carbs_g: 10, protein_g: 5, fat_g: 4,
    }) });
  expect((await meals.getByDate('2026-05-02')).meals).toHaveLength(0);
  expect(network).not.toHaveBeenCalled();
});

it('signed-in external selection and meal logging preserve HTTP inputs and credentials across departure', async () => {
  setGuestMode(false);
  setToken('test-token');
  const external = externalFood('HTTP apple');
  const saving = deferred<Response>();
  const logging = deferred<Response>();
  const requests: { path: string; method: string; body: unknown }[] = [];
  const network = vi.fn(async (url: string, options?: RequestInit) => {
    const path = url.replace('/api', '');
    requests.push({ path, method: options?.method ?? 'GET', body: options?.body ? JSON.parse(String(options.body)) : null });
    if (path === '/foods/recent') return Response.json({ foods: [] });
    if (path.startsWith('/foods/search?')) return Response.json({ foods: [], external: [external] });
    if (path === '/foods/save-external') return saving.promise;
    if (path === '/meals') return logging.promise;
    throw new Error(`Unexpected request: ${path}`);
  });
  vi.stubGlobal('fetch', network);
  go('/log?date=2026-04-01&meal=breakfast');
  change('food-search', 'apple');
  await vi.advanceTimersByTimeAsync(400);
  click('.food-item');
  saving.resolve(Response.json({ food: { ...food('HTTP apple'), id: 91 } }));
  await settle();
  expect(document.querySelector('#modal-food-name')!.textContent).toBe('HTTP apple');
  change('servings-input', '3');
  const select = document.querySelector<HTMLSelectElement>('#unit-select')!;
  select.value = '0';
  select.dispatchEvent(new Event('change'));
  click('#add-food-btn');
  go('/other');
  const current = document.querySelector('#app')!.innerHTML;
  logging.resolve(Response.json({ meal: { id: 17 } }));
  await settle();
  expect(window.location.hash).toBe('#/other');
  expect(document.querySelector('#app')!.innerHTML).toBe(current);
  expect(requests).toContainEqual({ path: '/foods/save-external', method: 'POST', body: external });
  expect(requests).toContainEqual({ path: '/meals', method: 'POST', body: {
    date: '2026-04-01', mealType: 'breakfast', foodId: 91, servings: 6, unitLabel: 'cup', unitScale: 2,
  } });
  expect(network.mock.calls.every(([, options]) => options?.credentials === 'include'
    && new Headers(options.headers).get('Authorization') === 'Bearer test-token')).toBe(true);
});
