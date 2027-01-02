import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PackFood } from './food-pack';
import { mountFoodSearch, type FoodSearchResult } from './food-search-session';
import { fakePack, packFood } from './test/food-pack-fixtures';
import { deferred, externalFood, food } from './test/food-search-fixtures';
import type { Food } from './types';

const disposals: (() => void)[] = [];
const settle = () => vi.advanceTimersByTimeAsync(0);
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  disposals.splice(0).forEach(dispose => dispose());
  document.body.replaceChildren();
  vi.useRealTimers();
});

async function setup(pack: ReturnType<typeof fakePack>, { kind = 'meal', entered = [], saved = [] }: {
  kind?: 'meal' | 'ingredient'; entered?: Food[]; saved?: Food[];
} = {}) {
  const root = document.createElement('section');
  root.innerHTML = kind === 'meal'
    ? '<input id="food-search"><div id="tab-content"></div>'
    : '<input id="ing-search"><div id="ing-results" class="hidden"></div>';
  document.body.append(root);
  const input = root.querySelector('input')!;
  const host = root.querySelector('div')!;
  const operations = {
    search: vi.fn(async (_query: string, _onSaved?: (foods: Food[]) => void): Promise<FoodSearchResult> => ({ foods: [], external: [] })),
    recent: vi.fn(async () => ({ foods: [] as Food[] })),
    saveExternal: vi.fn(async (_food: unknown) => ({ food: food('Saved') })),
  };
  const selected = vi.fn();
  const unknown = vi.fn();
  const session = mountFoodSearch(root, {
    kind, foods: operations, pack, onSelect: selected, onUnknownNutrition: unknown,
    findEnteredFoods: kind === 'meal' ? () => entered : undefined, findSavedFoods: () => saved,
  });
  disposals.push(session.dispose);
  session.setActive(true);
  await settle();
  const type = (value: string) => {
    input.value = value;
    input.dispatchEvent(new Event('input'));
  };
  const names = () => [...host.querySelectorAll('.food-item-name')].map(row => row.textContent);
  const headings = () => [...host.querySelectorAll('h4')].map(row => row.textContent);
  const online = () => host.querySelector<HTMLButtonElement>('.search-online');
  return { root, input, host, operations, selected, unknown, session, type, names, headings, online };
}

it('shows pack foods without the typing pause, below the caller\'s own, and leaves the online services alone', async () => {
  const mine = { ...food('My oats'), id: 5 };
  const kept = { ...food('Kept oats'), id: 6 };
  const view = await setup(fakePack([packFood('Rolled oats')]), { entered: [mine], saved: [mine, kept] });
  view.type('oats');
  await settle();
  expect(view.names()).toEqual(['My oats', 'Kept oats', 'Rolled oats']);
  expect(view.headings()).toEqual(['Entered Foods', 'Saved Foods', 'Fareloch Foods']);
  expect(view.host.querySelector('.api-attribution')!.textContent).toBe('Open Food Facts (Open Database Licence)');
  await vi.advanceTimersByTimeAsync(5000);
  expect(view.operations.search).not.toHaveBeenCalled();
});

it('asks the online services when the user taps Search online, and drops what the pack already shows', async () => {
  const view = await setup(fakePack([packFood('Rolled oats')]));
  view.operations.search.mockResolvedValue({
    foods: [], external: [{ ...externalFood('Same oats'), source: 'openfoodfacts', sourceId: '12345678905', barcode: '12345678905' }, externalFood('Other oats')],
  });
  view.type('oats');
  await settle();
  const row = view.host.querySelector('.food-item');
  view.online()!.click();
  await settle();
  expect(view.operations.search).toHaveBeenCalledTimes(1);
  expect(view.names()).toEqual(['Rolled oats', 'Other oats']);
  expect(view.host.querySelector('.food-item')).toBe(row);
  expect(view.online()).toBeNull();
});

it('asks the online services after the typing pause when the pack has no good match', async () => {
  const view = await setup(fakePack([packFood('Goat cheese')]));
  view.type('oats');
  await vi.advanceTimersByTimeAsync(399);
  expect(view.operations.search).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(view.operations.search).toHaveBeenCalledTimes(1);
});

it('searches exactly as before when there is no pack', async () => {
  const view = await setup(fakePack([], 'absent'), { saved: [food('Kept oats')] });
  view.operations.search.mockResolvedValue({ foods: [food('Kept oats')], external: [] });
  view.type('oats');
  await vi.advanceTimersByTimeAsync(399);
  expect(view.names()).toEqual([]);
  expect(view.operations.search).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(view.headings()).toEqual(['Saved Foods']);
});

it('waits a little longer for a slow pack, then goes online, and puts late pack foods below the rows on screen', async () => {
  const slow = deferred<PackFood[]>();
  const pack = fakePack();
  pack.search.mockReturnValue(slow.promise);
  const view = await setup(pack);
  view.operations.search.mockResolvedValue({ foods: [], external: [externalFood('Online oats')] });
  view.type('oats');
  await vi.advanceTimersByTimeAsync(1499);
  expect(view.operations.search).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(view.names()).toEqual(['Online oats']);
  const row = view.host.querySelector('.food-item');
  slow.resolve([packFood('Rolled oats')]);
  await settle();
  expect(view.names()).toEqual(['Online oats', 'Rolled oats']);
  expect(view.host.querySelector('.food-item')).toBe(row);
  expect(view.online()).toBeNull();
});

it('goes online at once when a slow pack answers without a good match', async () => {
  const slow = deferred<PackFood[]>();
  const pack = fakePack();
  pack.search.mockReturnValue(slow.promise);
  const view = await setup(pack);
  view.type('oats');
  await vi.advanceTimersByTimeAsync(600);
  slow.resolve([]);
  await settle();
  expect(view.operations.search).toHaveBeenCalledTimes(1);
});

it('ignores a pack answer for a replaced query and after disposal', async () => {
  const first = deferred<PackFood[]>();
  const last = deferred<PackFood[]>();
  const pack = fakePack();
  pack.search.mockReturnValueOnce(first.promise).mockReturnValueOnce(last.promise);
  const view = await setup(pack);
  view.type('oats');
  view.type('rice');
  first.resolve([packFood('Rolled oats')]);
  await settle();
  expect(view.names()).toEqual([]);
  view.session.dispose();
  const before = view.host.innerHTML;
  last.resolve([packFood('Rice')]);
  await vi.advanceTimersByTimeAsync(5000);
  expect(view.host.innerHTML).toBe(before);
  expect(view.operations.search).not.toHaveBeenCalled();
});

it('retires pack rows on the next query', async () => {
  const view = await setup(fakePack([packFood('Rolled oats')]));
  view.type('oats');
  await settle();
  const old = view.host.querySelector<HTMLElement>('.food-item')!;
  view.type('oat');
  old.click();
  await settle();
  expect(view.operations.saveExternal).not.toHaveBeenCalled();
});

it('keeps rows still when Entered Foods refresh under pack rows', async () => {
  const entered: Food[] = [];
  const view = await setup(fakePack([packFood('Rolled oats')]), { entered });
  view.type('oats');
  await settle();
  entered.push(food('Late oats'));
  view.session.refreshEnteredFoods();
  expect(view.names()).toEqual(['Rolled oats']);
  view.type('oat');
  await settle();
  expect(view.names()).toEqual(['Late oats', 'Rolled oats']);
});

it('saves a chosen pack food with the numbers of its serving', async () => {
  const view = await setup(fakePack([packFood('Rolled oats')]));
  view.type('oats');
  await settle();
  view.host.querySelector<HTMLElement>('.food-item')!.click();
  await settle();
  expect(view.operations.saveExternal).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    name: 'Rolled oats', servingSize: 40, calories: 152, source: 'openfoodfacts', sourceId: '0012345678905',
  }));
  expect(view.selected).toHaveBeenCalledTimes(1);
});

it('says which numbers are not known and what was checked against the label', async () => {
  const none = { calories: null, carbsG: null, proteinG: null, fatG: null, fiberG: null, sugarG: null };
  const view = await setup(fakePack([
    packFood('Oats A', { checked: 'label' }),
    packFood('Oats B', { sourceId: 'b', code: '2', checked: 'sources', per100: { ...none, calories: 380, proteinG: 10 } }),
    packFood('Oats C', { sourceId: 'c', code: '3', per100: none }),
  ]));
  view.type('oats');
  await settle();
  const [a, b, c] = view.host.querySelectorAll<HTMLElement>('.food-item');
  expect(a.textContent).toContain('Checked against the label');
  expect(a.textContent).not.toContain('not known');
  expect(b.textContent).toContain('Carbs and fat not known');
  expect(b.textContent).not.toContain('Checked against');
  expect([...b.querySelectorAll('.macro-chip')].map(chip => chip.textContent)).toEqual(['152', '4p']);
  expect(c.textContent).toContain('Nutrition not known');
  expect(c.querySelector('.macro-chip')).toBeNull();
  c.click();
  await settle();
  expect(view.operations.saveExternal).not.toHaveBeenCalled();
  expect(view.unknown).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: 'Oats C', barcode: '3' }));
});

it('serves recipe ingredients from the pack too', async () => {
  const view = await setup(fakePack([packFood('Rolled oats')]), { kind: 'ingredient', saved: [food('Kept oats')] });
  view.type('oats');
  await settle();
  expect(view.host.classList.contains('hidden')).toBe(false);
  expect(view.names()).toEqual(['Kept oats', 'Rolled oats']);
  expect(view.online()!.type).toBe('button');
  view.type('');
  expect(view.host.classList.contains('hidden')).toBe(true);
});

it('puts the rest of an online answer below pack rows that arrived meanwhile', async () => {
  const slow = deferred<PackFood[]>();
  const rest = deferred<FoodSearchResult>();
  const pack = fakePack();
  pack.search.mockReturnValue(slow.promise);
  const view = await setup(pack);
  const stored = food('Server oats');
  view.operations.search.mockImplementation((_query, onSaved) => {
    onSaved!([stored]);
    return rest.promise;
  });
  view.type('oats');
  await vi.advanceTimersByTimeAsync(1500);
  slow.resolve([packFood('Rolled oats')]);
  await settle();
  const rows = [...view.host.querySelectorAll<HTMLElement>('.food-item')];
  expect(view.names()).toEqual(['Server oats', 'Rolled oats']);
  rest.resolve({ foods: [stored], external: [externalFood('Online oats')] });
  await settle();
  expect(view.names()).toEqual(['Server oats', 'Rolled oats', 'Online oats']);
  expect([...view.host.querySelectorAll('.food-item')].slice(0, 2)).toEqual(rows);
  expect(view.host.textContent).not.toContain('Searching external foods');
  rows[0].click();
  expect(view.selected).toHaveBeenCalledExactlyOnceWith(stored);
});

it('adds no Saved Foods above online rows when it learns of the pack late', async () => {
  const slow = deferred<PackFood[]>();
  const status = deferred<Awaited<ReturnType<ReturnType<typeof fakePack>['status']>>>();
  const pack = fakePack();
  pack.search.mockReturnValue(slow.promise);
  pack.status.mockReturnValue(status.promise);
  const kept = food('Kept oats');
  const view = await setup(pack, { saved: [kept, { ...food('More kept oats'), id: 99 }] });
  view.operations.search.mockResolvedValue({ foods: [kept], external: [externalFood('Online oats')] });
  view.type('oats');
  await vi.advanceTimersByTimeAsync(400);
  expect(view.names()).toEqual(['Kept oats', 'Online oats']);
  slow.resolve([packFood('Rolled oats')]);
  await settle();
  expect(view.names()).toEqual(['Kept oats', 'Online oats', 'Rolled oats']);
});
