import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { recipes, setToken } from './api';
import { setState } from './state';
import { deferred } from './test/food-search-fixtures';
import { recipeSummary, signInAs } from './test/recipe-fixtures';
import type { Recipe } from './types';

let userId = 173;
let oats: Recipe;
let rice: Recipe;
const list = (...rows: Recipe[]) => Response.json({ recipes: rows });

beforeEach(() => {
  localStorage.clear();
  signInAs(++userId);
  oats = recipeSummary(8, userId, 'Blueberry Oats');
  rice = recipeSummary(9, userId, 'Lemon Rice');
  window.history.replaceState(null, '', '#/recipes');
});

afterEach(() => {
  setState({ user: null });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('returns the same complete list as search when a newer read finishes first', async () => {
  const older = deferred<Response>();
  const mockedFetch = vi.fn().mockResolvedValueOnce(list(oats))
    .mockReturnValueOnce(older.promise).mockResolvedValueOnce(list(oats));
  vi.stubGlobal('fetch', mockedFetch);
  await recipes.list();
  const pending = recipes.list();
  expect(await recipes.list()).toEqual({ recipes: [oats] });
  older.resolve(list(rice));
  expect(await pending).toEqual({ recipes: [oats] });
  expect(recipes.savedMatches('  OATS  ')).toEqual([oats]);
  expect(recipes.savedMatches('rice')).toEqual([]);
  expect(mockedFetch).toHaveBeenCalledTimes(3);
});

it('accepts the older complete list when a newer read fails', async () => {
  const older = deferred<Response>();
  vi.stubGlobal('fetch', vi.fn().mockReturnValueOnce(older.promise).mockResolvedValueOnce(
    Response.json({ error: 'Try again later' }, { status: 503 }),
  ));
  const pending = recipes.list();
  await expect(recipes.list()).rejects.toThrow('Try again later');
  older.resolve(list(oats));
  expect(await pending).toEqual({ recipes: [oats] });
  expect(recipes.savedMatches('oats')).toEqual([oats]);
});

it('rereads a pre-write list when a successful legacy write has no summary', async () => {
  const older = deferred<Response>();
  const reconciliation = deferred<Response>();
  const renamed = { ...oats, name: 'Cinnamon Oats' };
  const mockedFetch = vi.fn()
    .mockReturnValueOnce(older.promise)
    .mockResolvedValueOnce(Response.json({ success: true }))
    .mockReturnValueOnce(reconciliation.promise)
    .mockResolvedValueOnce(list(renamed, rice));
  vi.stubGlobal('fetch', mockedFetch);

  const pending = recipes.list();
  expect(await recipes.update(oats.id, { name: renamed.name })).toEqual({ success: true });
  expect(recipes.savedMatches('oats')).toEqual([]);
  older.resolve(list(oats, rice));
  expect(await pending).toEqual({ recipes: [renamed, rice] });
  expect(recipes.savedMatches('oats')).toEqual([renamed]);
  expect(mockedFetch.mock.calls.map(([url]) => url)).toEqual([
    '/api/recipes', `/api/recipes/${oats.id}?includeSummary=true`, '/api/recipes', '/api/recipes',
  ]);
  reconciliation.resolve(list(renamed, rice));
});

it('uses a complete post-mutation reconciliation for a delayed foreground list', async () => {
  const older = deferred<Response>();
  const mockedFetch = vi.fn()
    .mockReturnValueOnce(older.promise)
    .mockResolvedValueOnce(Response.json({ success: true, userId }))
    .mockResolvedValueOnce(list(rice));
  vi.stubGlobal('fetch', mockedFetch);

  const pending = recipes.list();
  await recipes.delete(oats.id);
  await vi.waitFor(() => expect(recipes.savedMatches('rice')).toEqual([rice]));
  older.resolve(list(oats, rice));
  expect(await pending).toEqual({ recipes: [rice] });
  expect(mockedFetch).toHaveBeenCalledTimes(3);
});

it.each([
  { deletion: 'owned', update: 'summary' },
  { deletion: 'owned', update: 'legacy' },
  { deletion: 'legacy', update: 'legacy' },
])('accepts a post-delete list after $deletion deletion and a delayed $update update response', async ({ deletion, update }) => {
  const discarded = recipeSummary(1, userId, 'Old Oats');
  const survivor = recipeSummary(2, userId, 'Fresh Rice');
  const delayedUpdate = deferred<Response>();
  const pendingList = deferred<Response>();
  let lists = 0;
  vi.stubGlobal('fetch', vi.fn(async (_url: string, options: RequestInit) => {
    if (options.method === 'PUT') return delayedUpdate.promise;
    if (options.method === 'DELETE') return Response.json(deletion === 'owned' ? { success: true, userId } : { success: true });
    if (++lists === 1) return Response.json({ recipes: [discarded] });
    if (lists === 2) return Response.json({ recipes: [] });
    if (lists === 3) return pendingList.promise;
    return Response.json({ error: 'Try again later' }, { status: 503 });
  }));

  await recipes.list();
  const pendingUpdate = recipes.update(discarded.id, { name: 'Delayed Oats' });
  await recipes.delete(discarded.id);
  const foreground = recipes.list();
  if (update === 'summary') {
    delayedUpdate.resolve(Response.json({ success: true, summary: { ...discarded, name: 'Delayed Oats' } }));
  } else {
    delayedUpdate.resolve(Response.json({ success: true }));
  }
  await pendingUpdate;
  const expected = { recipes: [survivor] };
  pendingList.resolve(Response.json(expected));
  await expect(foreground).resolves.toEqual(expected);
  expect(recipes.savedMatches('rice')).toEqual([survivor]);
});

it.each(['view', 'account', 'token'])('discards a superseded list without rereading after a change of %s', async owner => {
  const older = deferred<Response>();
  const reconciliation = deferred<Response>();
  const mockedFetch = vi.fn()
    .mockReturnValueOnce(older.promise)
    .mockResolvedValueOnce(Response.json({ success: true, userId }))
    .mockReturnValueOnce(reconciliation.promise);
  vi.stubGlobal('fetch', mockedFetch);

  let mounted = true;
  const pending = recipes.list(() => mounted);
  await recipes.delete(oats.id);
  if (owner === 'view') mounted = false;
  else if (owner === 'account') signInAs(999);
  else setToken('changed-token');
  older.resolve(list(oats, rice));
  expect(await pending).toEqual({ recipes: [] });
  expect(mockedFetch).toHaveBeenCalledTimes(3);
  signInAs(userId);
  expect(recipes.savedMatches('oats')).toEqual([]);
  expect(recipes.savedMatches('rice')).toEqual([]);
  reconciliation.resolve(list(rice));
});

it.each([
  { defect: 'conflicting envelope owner', payload: () => ({ userId: userId + 1, recipes: [oats] }) },
  { defect: 'conflicting row owner', payload: () => ({ recipes: [oats, { ...rice, user_id: userId + 1 }] }) },
  { defect: 'invalid row', payload: () => ({ userId, recipes: [{ ...rice, perServing: null }] }) },
  { defect: 'missing envelope', payload: () => null },
])('rejects a signed-in list with a $defect', async ({ payload }) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(list(oats)).mockResolvedValueOnce(Response.json(payload())));
  await recipes.list();
  await expect(recipes.list()).rejects.toThrow('Invalid Recipe list');
  expect(recipes.savedMatches('oats')).toEqual([oats]);
  expect(recipes.savedMatches('rice')).toEqual([]);
});

it('keeps the foreground login redirect and reports HTTP failures with a warmed list', async () => {
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(list(oats))
    .mockResolvedValueOnce(Response.json({ error: 'Try again later' }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({}, { status: 401 })));
  await recipes.list();
  await expect(recipes.list()).rejects.toThrow('Try again later');
  expect(window.location.hash).toBe('#/recipes');
  await expect(recipes.list()).rejects.toThrow('Not authenticated');
  expect(window.location.hash).toBe('#/login');
  expect(recipes.savedMatches('oats')).toEqual([oats]);
});

it('leaves an unknown account list on the direct foreground path without warming search', async () => {
  setState({ user: null });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(list(oats)).mockResolvedValueOnce(Response.json({}, { status: 401 })));
  expect(await recipes.list()).toEqual({ recipes: [oats] });
  await expect(recipes.list()).rejects.toThrow('Not authenticated');
  expect(window.location.hash).toBe('#/login');
  signInAs(userId);
  expect(recipes.savedMatches('oats')).toEqual([]);
});

it('uses a warmed empty list only for a network failure', async () => {
  localStorage.setItem(`recipe_search:${userId}`, '[]');
  vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch'))
    .mockResolvedValueOnce(Response.json({ error: 'Service unavailable' }, { status: 503 })));
  expect(await recipes.list()).toEqual({ userId, recipes: [] });
  await expect(recipes.list()).rejects.toThrow('Service unavailable');
});

it('keeps a newly accepted legacy list in memory when device storage cannot persist it', async () => {
  const key = `recipe_search:${userId}`;
  localStorage.setItem(key, JSON.stringify([rice, { ...oats, user_id: userId + 1 }]));
  expect(recipes.savedMatches('rice')).toEqual([rice]);
  expect(recipes.savedMatches('oats')).toEqual([]);
  const setItem = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, name, value) {
    if (name === key) throw new DOMException('Quota exceeded', 'QuotaExceededError');
    setItem.call(this, name, value);
  });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(list(oats)).mockRejectedValueOnce(new TypeError('Failed to fetch')));
  expect(await recipes.list()).toEqual({ recipes: [oats] });
  expect(recipes.savedMatches('oats')).toEqual([oats]);
  expect(await recipes.list()).toEqual({ userId, recipes: [oats] });
});

it('keeps the not-known flag of a summary, and accepts lists from servers that do not send it', async () => {
  const gaps = { ...rice, ingredientsNotKnown: true };
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(list(oats, gaps)).mockResolvedValueOnce(list(oats, rice)));
  await recipes.list();
  expect(recipes.savedMatches('rice')).toEqual([gaps]);
  expect(JSON.parse(localStorage.getItem(`recipe_search:${userId}`)!)[1].ingredientsNotKnown).toBe(true);
  await recipes.list();
  expect(recipes.savedMatches('rice')).toEqual([rice]);
  expect(recipes.savedMatches('oats')).toEqual([oats]);
});
