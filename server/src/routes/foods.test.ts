import { mkdtempSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import express from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { signToken } from '../middleware/auth.js';
import { getDb, initDb } from '../db.js';
import foodRoutes from './foods.js';

process.env.JWT_SECRET = 'test-secret';

const oats = {
  name: 'Rolled oats',
  brand: "Bob's Red Mill",
  barcode: '012345678905',
  servingSize: 40,
  servingUnit: 'g',
  calories: 150,
  carbsG: 27,
  proteinG: 5,
  fatG: 2.5,
  fiberG: 4,
  sugarG: 1,
  source: 'usda',
  sourceId: '168878',
  measures: [{ label: '1/2 cup', gramWeight: 40 }],
};

let server: Server;
let port: number;

beforeEach(() => {
  vi.stubEnv('FATSECRET_CLIENT_ID', '');
  vi.stubEnv('FATSECRET_CLIENT_SECRET', '');
  vi.stubEnv('USDA_API_KEY', '');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fareloch-foods-'));
  initDb(join(dir, 'macros.db'));
  const app = express();
  app.use(express.json());
  app.use('/api/foods', foodRoutes);
  server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('expected a tcp port');
  port = address.port;
});

afterAll(async () => {
  vi.unstubAllGlobals();
  server.close();
  await once(server, 'close');
  getDb().close();
});

function addUser(email: string, firstName: string): number {
  const result = getDb().prepare(
    'INSERT INTO users (email, password_hash, first_name) VALUES (?, ?, ?)'
  ).run(email, 'hash', firstName);
  return Number(result.lastInsertRowid);
}

function tokenFor(userId: number, email: string, firstName: string): string {
  return signToken({ userId, email, firstName, tokenVersion: 0 });
}

async function postSave(token: string | null, body: unknown) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`http://127.0.0.1:${port}/api/foods/save-external`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json() };
}

async function getBarcode(code: string, token: string | null) {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`http://127.0.0.1:${port}/api/foods/barcode/${code}`, { headers });
  return { status: res.status, data: await res.json() };
}

function upstream(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function product(name: string): Response {
  return upstream({
    status: 1,
    product: {
      product_name: name,
      brands: 'Pod',
      serving_quantity: '80',
      serving_quantity_unit: 'g',
      nutriments: {
        'energy-kcal_serving': 90,
        carbohydrates_serving: 12,
        proteins_serving: 6,
        fat_serving: 1,
        fiber_serving: 4,
        sugars_serving: 2,
      },
    },
  });
}

const realFetch = globalThis.fetch.bind(globalThis);

function stubUpstream(product: (url: URL, init?: RequestInit) => Response | Promise<Response>) {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.startsWith('http://127.0.0.1')) return realFetch(input, init);
    return product(new URL(url), init);
  }));
}

it('saved-only search returns matching caller foods without contacting external services', async () => {
  const ada = addUser('saved-search-ada@example.com', 'Ada');
  const grace = addUser('saved-search-grace@example.com', 'Grace');
  const token = tokenFor(ada, 'saved-search-ada@example.com', 'Ada');
  const saved = await postSave(token, { ...oats, name: 'Banana', brand: 'Repeat foods', sourceId: 'banana' });
  await postSave(token, { ...oats, name: 'Unrelated oats' });
  await postSave(tokenFor(grace, 'saved-search-grace@example.com', 'Grace'), {
    ...oats, name: 'Private banana', sourceId: 'private-banana',
  });
  const upstreamCalls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('http://127.0.0.1')) return realFetch(input, init);
    upstreamCalls.push(url);
    return upstream({ products: [], foods: [] });
  }));

  for (const query of ['BANANA', 'repeat']) {
    const response = await fetch(`http://127.0.0.1:${port}/api/foods/search?q=${query}&savedOnly=true`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ foods: [saved.data.food], external: [] });
  }
  const unsigned = await fetch(`http://127.0.0.1:${port}/api/foods/search?q=banana&savedOnly=true`);
  expect(await unsigned.json()).toEqual({ foods: [], external: [] });
  expect(upstreamCalls).toEqual([]);
});

it('serves the caller’s distinct, visible Entered Foods from all Meal history', async () => {
  const account = addUser('entered-owner@example.com', 'Ada');
  const other = addUser('entered-other@example.com', 'Grace');
  const token = tokenFor(account, 'entered-owner@example.com', 'Ada');
  const otherToken = tokenFor(other, 'entered-other@example.com', 'Grace');
  const older = (await postSave(token, { ...oats, name: 'Historic rolled oats' })).data.food;
  const unlogged = (await postSave(token, { ...oats, name: 'Unlogged oats', sourceId: 'unlogged' })).data.food;
  const hidden = (await postSave(otherToken, { ...oats, name: 'Private oats' })).data.food;
  const insertFood = getDb().prepare('INSERT INTO foods (name, source) VALUES (?, ?)');
  const insertMeal = getDb().prepare(`
    INSERT INTO meal_logs (user_id, date, meal_type, food_id, created_at)
    VALUES (?, ?, 'breakfast', ?, ?)
  `);
  insertMeal.run(account, '2020-01-01', older.id, '2020-01-01');
  insertMeal.run(account, '2020-01-02', older.id, '2020-01-02');
  insertMeal.run(other, '2020-01-02', unlogged.id, '2020-01-02');
  insertMeal.run(account, '2020-01-03', hidden.id, '2020-01-03');
  insertMeal.run(account, '2020-01-04', null, '2020-01-04');
  for (let index = 0; index < 21; index++) {
    const { lastInsertRowid } = insertFood.run(`More recent food ${index}`, 'manual');
    insertMeal.run(account, '2026-04-01', lastInsertRowid, '2026-04-01');
  }

  const url = `http://127.0.0.1:${port}/api/foods`;
  const options = { headers: { Authorization: `Bearer ${token}` } };
  const recent = await fetch(`${url}/recent`, options);
  expect((await recent.json()).foods).not.toContainEqual(older);
  expect((await fetch(`${url}/entered`)).status).toBe(401);
  const response = await fetch(`${url}/entered`, options);
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toContain('no-store');
  const history = await response.json();
  expect(history.userId).toBe(account);
  expect(history.foods).toHaveLength(22);
  expect(history.foods.filter((food: { id: number }) => food.id === older.id)).toEqual([older]);
  const ids = history.foods.map((food: { id: number }) => food.id);
  expect(ids).not.toContain(unlogged.id);
  expect(ids).not.toContain(hidden.id);
  expect(history.saved).toEqual([unlogged]);
  expect(await (await fetch(`${url}/entered`, { headers: { Authorization: `Bearer ${otherToken}` } })).json())
    .toEqual({ userId: other, foods: [], saved: [hidden] });
});

it('refuses to save an external food without a signed-in caller', async () => {
  const missing = await postSave(null, oats);
  expect(missing.status).toBe(401);
  expect(missing.data).toEqual({ error: 'Not authenticated' });

  const invalid = await postSave('not-a-token', oats);
  expect(invalid.status).toBe(401);
  expect(invalid.data).toEqual({ error: 'Invalid or expired token' });
});

it('saves an external food under the signed-in caller', async () => {
  const ada = addUser('ada@example.com', 'Ada');
  const saved = await postSave(tokenFor(ada, 'ada@example.com', 'Ada'), oats);

  expect(saved.status).toBe(200);
  expect(saved.data.food).toMatchObject({
    user_id: ada,
    name: 'Rolled oats',
    brand: "Bob's Red Mill",
    barcode: '012345678905',
    serving_size: 40,
    serving_unit: 'g',
    calories: 150,
    carbs_g: 27,
    protein_g: 5,
    fat_g: 2.5,
    fiber_g: 4,
    sugar_g: 1,
    source: 'usda',
    source_id: '168878',
  });
  expect(JSON.parse(saved.data.food.measures)).toEqual([{ label: '1/2 cup', gramWeight: 40 }]);
});

it('returns the same caller saved food for the same source and source id', async () => {
  const ada = addUser('ada-again@example.com', 'Ada');
  const first = await postSave(tokenFor(ada, 'ada-again@example.com', 'Ada'), oats);
  const second = await postSave(tokenFor(ada, 'ada-again@example.com', 'Ada'), {
    ...oats,
    name: 'Not the saved oats',
    calories: 1,
  });

  expect(second.status).toBe(200);
  expect(second.data.food.id).toBe(first.data.food.id);
  expect(second.data.food.name).toBe('Rolled oats');
  expect(second.data.food.calories).toBe(150);
  expect(second.data.food.user_id).toBe(ada);
});

it('does not return another caller food for the same source and source id', async () => {
  const ada = addUser('ada-owner@example.com', 'Ada');
  const grace = addUser('grace@example.com', 'Grace');
  const adas = await postSave(tokenFor(ada, 'ada-owner@example.com', 'Ada'), oats);
  const graces = await postSave(tokenFor(grace, 'grace@example.com', 'Grace'), {
    ...oats,
    name: 'Steel cut oats',
    calories: 170,
  });

  expect(graces.status).toBe(200);
  expect(graces.data.food.id).not.toBe(adas.data.food.id);
  expect(graces.data.food).toMatchObject({
    user_id: grace,
    name: 'Steel cut oats',
    calories: 170,
    source: 'usda',
    source_id: '168878',
  });
});

it('maps custom Food validation, My Foods, partial edits, and deletion to their HTTP contracts', async () => {
  const email = 'custom-foods@example.com';
  const ada = addUser(email, 'Ada');
  const token = tokenFor(ada, email, 'Ada');
  const otherEmail = 'other-custom-foods@example.com';
  const otherToken = tokenFor(addUser(otherEmail, 'Grace'), otherEmail, 'Grace');

  async function request(path: string, method = 'GET', body?: unknown, callerToken = token) {
    const res = await fetch(`http://127.0.0.1:${port}/api/foods${path}`, {
      method,
      headers: { Authorization: `Bearer ${callerToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, data: await res.json() };
  }

  expect(await request('', 'POST', { name: '' })).toEqual({ status: 400, data: { error: 'Name is required' } });
  const created = await request('', 'POST', { name: 'Porridge', brand: 'Mill', calories: 93.125 });
  expect(created).toMatchObject({ status: 200, data: { food: {
    id: expect.any(Number), user_id: ada, name: 'Porridge', source: 'manual', calories: 93.125,
  } } });
  const food = created.data.food;
  const path = `/00${food.id}`;
  const missing = { status: 404, data: { error: 'Food not found' } };
  expect(await request(path, 'PUT', { name: {} }, otherToken)).toEqual(missing);
  expect(await request(path, 'DELETE', undefined, otherToken)).toEqual(missing);

  const updated = { ...food, name: '', serving_size: 0 };
  expect(await request(path, 'PUT', { name: '', servingSize: 0, brand: null })).toEqual({
    status: 200, data: { food: updated },
  });
  expect(await request('/custom')).toEqual({ status: 200, data: { foods: [updated] } });
  expect(await request(path, 'DELETE')).toEqual({ status: 200, data: { success: true } });
  expect(await request(path, 'DELETE')).toEqual(missing);
  expect(await request('/custom')).toEqual({ status: 200, data: { foods: [] } });
});

it('returns a custom Food for a barcode only to its owner', async () => {
  stubUpstream(() => upstream({ status: 0 }));
  const ada = addUser('ada-custom-barcode@example.com', 'Ada');
  const grace = addUser('grace-custom-barcode@example.com', 'Grace');
  const adaToken = tokenFor(ada, 'ada-custom-barcode@example.com', 'Ada');
  const created = await fetch(`http://127.0.0.1:${port}/api/foods`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adaToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'PrivateBarA',
      brand: 'DummyBrand',
      barcode: '9999999999990',
      servingSize: 1,
      servingUnit: 'serving',
      calories: 4242,
      carbsG: 1,
      proteinG: 2,
      fatG: 3,
    }),
  });
  const food = (await created.json()).food;
  expect(created.status).toBe(200);
  expect(food).toMatchObject({
    user_id: ada, name: 'PrivateBarA', barcode: '9999999999990', calories: 4242, source: 'manual',
  });

  const anonymous = await getBarcode('9999999999990', null);
  expect(anonymous.status).toBe(404);
  expect(anonymous.data).toEqual({ error: 'Product not found' });

  const asGrace = await getBarcode('9999999999990', tokenFor(grace, 'grace-custom-barcode@example.com', 'Grace'));
  expect(asGrace.status).toBe(404);
  expect(asGrace.data).toEqual({ error: 'Product not found' });

  const asAda = await getBarcode('9999999999990', adaToken);
  expect(asAda.status).toBe(200);
  expect(asAda.data.food.id).toBe(food.id);
  expect(asAda.data.food.user_id).toBe(ada);
  expect(asAda.data.food.name).toBe('PrivateBarA');
  expect(asAda.data.food.calories).toBe(4242);
});

it('returns an unowned catalog row, not another caller custom Food, to an unsigned caller', async () => {
  stubUpstream(() => product('Catalog beans'));
  const catalog = await getBarcode('9999999999991', null);
  expect(catalog.status).toBe(200);
  expect(catalog.data.food.name).toBe('Catalog beans');
  expect(catalog.data.food.calories).toBe(90);

  stubUpstream(() => upstream({ status: 0 }));
  const ada = addUser('ada-catalog-barcode@example.com', 'Ada');
  const grace = addUser('grace-catalog-barcode@example.com', 'Grace');
  const adaToken = tokenFor(ada, 'ada-catalog-barcode@example.com', 'Ada');
  const created = await fetch(`http://127.0.0.1:${port}/api/foods`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adaToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'PrivateBarB',
      barcode: '9999999999991',
      calories: 4242,
    }),
  });
  expect(created.status).toBe(200);
  const food = (await created.json()).food;
  expect(food.user_id).toBe(ada);
  expect(food.calories).toBe(4242);

  const anonymous = await getBarcode('9999999999991', null);
  expect(anonymous.status).toBe(200);
  expect(anonymous.data.food.id).toBe(catalog.data.food.id);
  expect(anonymous.data.food.name).toBe('Catalog beans');
  expect(anonymous.data.food.user_id).toBeNull();
  expect(anonymous.data.food.calories).toBe(catalog.data.food.calories);

  const asGrace = await getBarcode('9999999999991', tokenFor(grace, 'grace-catalog-barcode@example.com', 'Grace'));
  expect(asGrace.status).toBe(404);
  expect(asGrace.data).toEqual({ error: 'Product not found' });

  const asAda = await getBarcode('9999999999991', adaToken);
  expect(asAda.status).toBe(200);
  expect(asAda.data.food.id).toBe(food.id);
  expect(asAda.data.food.name).toBe('PrivateBarB');
  expect(asAda.data.food.user_id).toBe(ada);
  expect(asAda.data.food.calories).toBe(4242);
});

it('does not return another caller saved food from the barcode cache', async () => {
  stubUpstream(() => upstream({ status: 0 }));
  const ada = addUser('ada-barcode@example.com', 'Ada');
  const grace = addUser('grace-barcode@example.com', 'Grace');
  const adaToken = tokenFor(ada, 'ada-barcode@example.com', 'Ada');
  const saved = await postSave(adaToken, {
    ...oats,
    barcode: '000111222333',
    sourceId: 'barcode-oats',
  });

  const graces = await getBarcode('000111222333', tokenFor(grace, 'grace-barcode@example.com', 'Grace'));
  expect(graces.status).toBe(404);
  expect(graces.data).toEqual({ error: 'Product not found' });

  const guest = await getBarcode('000111222333', null);
  expect(guest.status).toBe(404);
  expect(guest.data).toEqual({ error: 'Product not found' });

  const adas = await getBarcode('000111222333', adaToken);
  expect(adas.status).toBe(200);
  expect(adas.data.food.id).toBe(saved.data.food.id);
  expect(adas.data.food.user_id).toBe(ada);
  expect(adas.data.food.name).toBe('Rolled oats');
});

it('returns an unowned barcode cache to a caller who is not signed in', async () => {
  stubUpstream(() => product('Shared beans'));
  const first = await getBarcode('444444444444', null);
  expect(first.status).toBe(200);
  expect(first.data.food.name).toBe('Shared beans');
  expect(first.data.food.calories).toBe(90);

  stubUpstream(() => {
    throw new Error('upstream should not be read');
  });
  const second = await getBarcode('444444444444', null);
  expect(second.status).toBe(200);
  expect(second.data.food.id).toBe(first.data.food.id);
  expect(second.data.food.name).toBe('Shared beans');
  expect(second.data.food.user_id).toBeNull();

  stubUpstream(() => upstream({ status: 0 }));
  const ada = addUser('ada-unowned@example.com', 'Ada');
  const signedIn = await getBarcode('444444444444', tokenFor(ada, 'ada-unowned@example.com', 'Ada'));
  expect(signedIn.status).toBe(404);
  expect(signedIn.data).toEqual({ error: 'Product not found' });
});

it('caches a barcode food under the signed-in caller', async () => {
  stubUpstream(() => product('Upstream peas'));
  const ada = addUser('ada-cache@example.com', 'Ada');
  const grace = addUser('grace-cache@example.com', 'Grace');
  const adaToken = tokenFor(ada, 'ada-cache@example.com', 'Ada');
  const first = await getBarcode('666666666666', adaToken);
  expect(first.status).toBe(200);
  expect(first.data.food.name).toBe('Upstream peas');
  expect(first.data.food.calories).toBe(90);

  stubUpstream(() => product('Different peas'));
  const second = await getBarcode('666666666666', adaToken);
  expect(second.status).toBe(200);
  expect(second.data.food.id).toBe(first.data.food.id);
  expect(second.data.food.name).toBe('Upstream peas');
  expect(second.data.food.user_id).toBe(ada);

  const graceToken = tokenFor(grace, 'grace-cache@example.com', 'Grace');
  const graces = await getBarcode('666666666666', graceToken);
  expect(graces.status).toBe(200);
  expect(graces.data.food.name).toBe('Different peas');
  expect(graces.data.food.calories).toBe(90);

  stubUpstream(() => {
    throw new Error('upstream should not be read');
  });
  const gracesCached = await getBarcode('666666666666', graceToken);
  expect(gracesCached.status).toBe(200);
  expect(gracesCached.data.food.id).toBe(graces.data.food.id);
  expect(gracesCached.data.food.name).toBe('Different peas');
  expect(gracesCached.data.food.user_id).toBe(grace);
});

async function search(query: string, token: string | null = null) {
  const response = await fetch(`http://127.0.0.1:${port}/api/foods/search?q=${encodeURIComponent(query)}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  return { status: response.status, data: await response.json() };
}

it('combines caller and unowned saved Foods with real external search candidates', async () => {
  const ada = addUser('combined-ada@example.com', 'Ada');
  const grace = addUser('combined-grace@example.com', 'Grace');
  const token = tokenFor(ada, 'combined-ada@example.com', 'Ada');
  const saved = await postSave(token, { ...oats, name: 'Combined saved oats', sourceId: 'combined' });
  await postSave(tokenFor(grace, 'combined-grace@example.com', 'Grace'), {
    ...oats, name: 'Combined private oats', sourceId: 'combined-private',
  });
  stubUpstream(() => product('Combined shared oats'));
  await getBarcode('880000000001', null);
  const shared = await getBarcode('880000000001', null);
  const queries: (string | null)[] = [];
  stubUpstream(url => {
    if (url.hostname === 'world.openfoodfacts.org') {
      queries.push(url.searchParams.get('search_terms'));
      return upstream({ products: [{ product_name: 'Combined external oats', code: 'off-combined' }] });
    }
    queries.push(url.searchParams.get('query'));
    return upstream({ foods: [{ description: 'Combined external oats', fdcId: 'usda-combined' }] });
  });
  expect(await search('  combined  ', token)).toEqual({ status: 200, data: {
    foods: [saved.data.food, shared.data.food],
    external: [
      {
        name: 'Combined external oats', brand: null, barcode: null, servingSize: 100, servingUnit: 'g',
        calories: null, carbsG: null, proteinG: null, fatG: null, fiberG: null, sugarG: null,
        source: 'usda', sourceId: 'usda-combined',
      },
      {
        name: 'Combined external oats', brand: null, barcode: 'off-combined', servingSize: 100, servingUnit: 'g',
        calories: null, carbsG: null, proteinG: null, fatG: null, fiberG: null, sugarG: null,
        source: 'openfoodfacts', sourceId: 'off-combined',
      },
    ],
  } });
  expect(queries).toEqual(['combined', 'combined']);
});

it('returns only external candidates for unsigned search even when matching saved Foods exist', async () => {
  const ada = addUser('unsigned-search@example.com', 'Ada');
  await postSave(tokenFor(ada, 'unsigned-search@example.com', 'Ada'), {
    ...oats, name: 'Unsigned oats', sourceId: 'unsigned',
  });
  stubUpstream(() => product('Unsigned oats'));
  await getBarcode('880000000002', null);
  stubUpstream(url => url.hostname === 'world.openfoodfacts.org'
    ? upstream({ products: [{ product_name: 'Unsigned oats', code: 'unsigned-external' }] })
    : upstream({ foods: [] }));
  const response = await search('Unsigned');
  expect(response.status).toBe(200);
  expect(response.data.foods).toEqual([]);
  expect(response.data.external).toEqual([{
    name: 'Unsigned oats', brand: null, barcode: 'unsigned-external', servingSize: 100, servingUnit: 'g',
    calories: null, carbsG: null, proteinG: null, fatG: null, fiberG: null, sugarG: null,
    source: 'openfoodfacts', sourceId: 'unsigned-external',
  }]);
});

it('bypasses upstream lookup on empty queries for signed and unsigned callers', async () => {
  const ada = addUser('empty-search@example.com', 'Ada');
  const calls: string[] = [];
  stubUpstream(url => {
    calls.push(String(url));
    throw new Error('No upstream expected');
  });
  for (const token of [null, tokenFor(ada, 'empty-search@example.com', 'Ada')]) {
    expect(await search('   ', token)).toEqual({ status: 200, data: { foods: [], external: [] } });
    const response = await fetch(`http://127.0.0.1:${port}/api/foods/search`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ foods: [], external: [] });
  }
  expect(calls).toEqual([]);
});

it('returns the same stored Open Food Facts row on the first scan and later ones', async () => {
  const calls: string[] = [];
  stubUpstream(url => {
    calls.push(String(url));
    return upstream({ status: 1, product: {
      product_name: 'Precise peas', serving_quantity: '40.5',
      nutriments: { 'energy-kcal_serving': 90.56, proteins_serving: 6.123 },
    } });
  });
  const cold = await getBarcode('880000000003', null);
  expect(cold.status).toBe(200);
  expect(cold.data.food).toEqual({
    id: expect.any(Number), user_id: null, name: 'Precise peas', brand: null, barcode: '880000000003',
    serving_size: 40.5, serving_unit: 'g', calories: 90.6, carbs_g: 0, protein_g: 6.1,
    fat_g: 0, fiber_g: 0, sugar_g: 0, source: 'openfoodfacts', source_id: '880000000003', measures: null,
    not_known: 'carbs_g,fat_g,fiber_g,sugar_g', fetched_at: expect.any(String), created_at: expect.any(String),
  });
  expect(await getBarcode('880000000003', null)).toEqual(cold);
  expect(calls).toHaveLength(1);
});

it('returns the first committed Food to both overlapping barcode lookups for the same owner', async () => {
  const ada = addUser('overlapping-barcode@example.com', 'Ada');
  const token = tokenFor(ada, 'overlapping-barcode@example.com', 'Ada');
  const code = '880000000006';
  const pending: Array<(response: Response) => void> = [];
  stubUpstream(() => new Promise<Response>(resolve => pending.push(resolve)));

  const first = getBarcode(code, token);
  await vi.waitFor(() => expect(pending).toHaveLength(1));
  const second = getBarcode(code, token);
  await vi.waitFor(() => expect(pending).toHaveLength(2));

  pending[1](product('First committed Food'));
  const cold = await second;
  pending[0](product('Slower candidate'));
  expect(cold).toMatchObject({ status: 200, data: { food: { name: 'First committed Food' } } });
  expect(await first).toEqual(cold);
});

it('stores FatSecret measures on the first scan and shares the search token', async () => {
  vi.stubEnv('FATSECRET_CLIENT_ID', 'route-client');
  vi.stubEnv('FATSECRET_CLIENT_SECRET', 'route-secret');
  const calls: string[] = [];
  let tokenRequests = 0;
  stubUpstream((url, init) => {
    calls.push(String(url));
    if (url.hostname === 'oauth.fatsecret.com') {
      tokenRequests++;
      return upstream({ access_token: 'route-token', expires_in: 3600 });
    }
    if (url.hostname !== 'platform.fatsecret.com') return upstream({ status: 0 });
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer route-token');
    if (url.searchParams.get('method') === 'foods.search') return upstream({ foods: { food: [] } });
    if (url.searchParams.get('method') === 'food.find_id_for_barcode') return upstream({ food_id: { value: 'fs-route' } });
    return upstream({ food: {
      food_id: 'fs-route', food_name: 'FatSecret beans', servings: { serving: {
        serving_description: '1/2 cup', metric_serving_amount: '80', metric_serving_unit: 'g',
        calories: '90.56', carbohydrate: '12.34', protein: '6.123', fat: '1.26', fiber: '4', sugar: '2',
      } },
    } });
  });
  expect(await search('beans')).toEqual({ status: 200, data: { foods: [], external: [] } });
  const ada = addUser('fatsecret-cache@example.com', 'Ada');
  const token = tokenFor(ada, 'fatsecret-cache@example.com', 'Ada');
  const cold = await getBarcode('880000000004', token);
  expect(cold).toEqual({ status: 200, data: { food: {
    id: expect.any(Number), user_id: ada, name: 'FatSecret beans', brand: null, barcode: '880000000004',
    serving_size: 80, serving_unit: 'g', calories: 91, carbs_g: 12.3, protein_g: 6.1,
    fat_g: 1.3, fiber_g: 4, sugar_g: 2, source: 'fatsecret', source_id: 'fs-route',
    measures: '[{"label":"1/2 cup","gramWeight":80}]',
    not_known: null, fetched_at: expect.any(String), created_at: expect.any(String),
  } } });
  expect(tokenRequests).toBe(1);
  calls.length = 0;
  expect(await getBarcode('880000000004', token)).toEqual(cold);
  expect(calls).toEqual([]);
});

it('returns partial external search and barcode not-found responses on upstream failures', async () => {
  stubUpstream(url => {
    if (url.hostname === 'api.nal.usda.gov') return upstream({ foods: [{ description: 'Rescue oats', fdcId: 'rescue' }] });
    throw new Error('provider offline');
  });
  const response = await search('Rescue');
  expect(response.status).toBe(200);
  expect(response.data.foods).toEqual([]);
  expect(response.data.external).toHaveLength(1);
  expect(response.data.external[0]).toMatchObject({ source: 'usda', sourceId: 'rescue' });
  expect(await getBarcode('880000000005', null)).toEqual({ status: 404, data: { error: 'Product not found' } });
});

it('looks a blank saved barcode row up again and corrects it under the same id, leaving its meals alone', async () => {
  const ada = addUser('blank-row@example.com', 'Ada');
  const token = tokenFor(ada, 'blank-row@example.com', 'Ada');
  const code = '880000000010';
  const id = Number(getDb().prepare(`
    INSERT INTO foods (user_id, name, barcode, serving_size, serving_unit, source, source_id)
    VALUES (?, 'Peas as logged', ?, 100, 'g', 'openfoodfacts', ?)
  `).run(ada, code, code).lastInsertRowid);
  const meal = getDb().prepare(`
    INSERT INTO meal_logs (user_id, date, meal_type, food_id, servings, calories) VALUES (?, '2026-01-01', 'lunch', ?, 2, 0)
  `).run(ada, id).lastInsertRowid;
  const readMeal = () => getDb().prepare('SELECT * FROM meal_logs WHERE id = ?').get(meal);
  const before = readMeal();

  // While nobody knows the numbers the row stays as it was and the scan says so.
  stubUpstream(() => upstream({ status: 1, product: { product_name: 'Upstream peas', brands: 'Pod', serving_quantity: 80 } }));
  expect(await getBarcode(code, token)).toEqual({ status: 404, data: {
    error: 'We found the product but not its nutrition',
    product: { name: 'Upstream peas', brand: 'Pod', barcode: code, servingSize: 80, servingUnit: 'g' },
  } });

  stubUpstream(() => product('Upstream peas'));
  const corrected = await getBarcode(code, token);
  // 90 kcal per 80 g, kept in the 100 g serving the meal was counted in.
  expect(corrected).toMatchObject({ status: 200, data: { food: {
    id, name: 'Peas as logged', brand: 'Pod', serving_size: 100, serving_unit: 'g', calories: 112.5, carbs_g: 15, not_known: null,
  } } });
  expect(readMeal()).toEqual(before);

  stubUpstream(() => { throw new Error('upstream should not be read'); });
  expect(await getBarcode(code, token)).toEqual(corrected);
});

it('does not save a product whose nutrition nobody knows', async () => {
  stubUpstream(() => upstream({ status: 1, product: { product_name: 'Mystery bar' } }));
  const before = getDb().prepare('SELECT COUNT(*) AS rows FROM foods').get();
  expect(await getBarcode('880000000011', null)).toMatchObject({ status: 404, data: { product: { name: 'Mystery bar' } } });
  expect(getDb().prepare('SELECT COUNT(*) AS rows FROM foods').get()).toEqual(before);
});

it('fetches a shared FatSecret barcode row again after 24 hours, in place, and never expires a user’s own', async () => {
  vi.stubEnv('FATSECRET_CLIENT_ID', 'expiry-client');
  vi.stubEnv('FATSECRET_CLIENT_SECRET', 'expiry-secret');
  let calories = '100';
  let answers = true;
  let lookups = 0;
  stubUpstream(url => {
    if (url.hostname === 'oauth.fatsecret.com') return upstream({ access_token: 'expiry-token', expires_in: 3600 });
    if (url.hostname !== 'platform.fatsecret.com' || !answers) return upstream({ status: 0 });
    if (url.searchParams.get('method') === 'food.find_id_for_barcode') {
      lookups++;
      return upstream({ food_id: { value: 'fs-expiry' } });
    }
    return upstream({ food: { food_id: 'fs-expiry', food_name: 'Expiring beans', servings: { serving: {
      serving_description: '1/2 cup', metric_serving_amount: '80', metric_serving_unit: 'g',
      calories, carbohydrate: '15', protein: '7', fat: '1',
    } } } });
  });
  const code = '880000000012';
  const ada = addUser('fatsecret-expiry@example.com', 'Ada');
  const token = tokenFor(ada, 'fatsecret-expiry@example.com', 'Ada');
  const shared = (await getBarcode(code, null)).data.food;
  const owned = (await getBarcode(code, token)).data.food;
  await getBarcode(code, null);
  expect(lookups).toBe(2);

  getDb().prepare("UPDATE foods SET fetched_at = datetime('now', '-25 hours') WHERE id IN (?, ?)").run(shared.id, owned.id);
  answers = false;
  expect((await getBarcode(code, null)).status).toBe(404);
  expect((await search('Expiring', token)).data.foods.map((food: { id: number }) => food.id)).toEqual([owned.id]);

  answers = true;
  calories = '110';
  expect((await getBarcode(code, null)).data.food).toMatchObject({ id: shared.id, calories: 110 });
  expect((await getBarcode(code, token)).data.food).toMatchObject({ id: owned.id, calories: 100 });
  expect(lookups).toBe(3);
});
