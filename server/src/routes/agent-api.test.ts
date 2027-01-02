// @vitest-environment node
import { once } from 'node:events';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcrypt';
import cookieParser from 'cookie-parser';
import express from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { getDb, initDb } from '../db.js';
import { signToken } from '../middleware/auth.js';
import api from './index.js';

const app = express().use(express.json(), cookieParser()).use('/api', api);
const server = createServer(app);
const currentPassword = 'temporary-test-password';
const http = globalThis.fetch;
let base: string;
let owner: string;
let other: string;
let hash: string;

beforeAll(async () => {
  vi.stubEnv('JWT_SECRET', 'agent-route-tests');
  vi.stubEnv('FATSECRET_CLIENT_ID', '');
  hash = await bcrypt.hash(currentPassword, 4);
  initDb(':memory:');
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('No server');
  base = `http://127.0.0.1:${address.port}/api`;
});

beforeEach(() => {
  const db = getDb();
  db.exec(`
    DELETE FROM meal_logs; DELETE FROM recipes; DELETE FROM foods; DELETE FROM weight_logs;
    DELETE FROM workout_days; DELETE FROM daily_checks; DELETE FROM password_reset_tokens; DELETE FROM users;
  `);
  function login(userId: number) {
    const email = `person${userId}@example.test`;
    db.prepare('INSERT INTO users (id, email, password_hash, first_name) VALUES (?, ?, ?, ?)').run(userId, email, hash, 'Test');
    return signToken({ userId, email, firstName: 'Test', tokenVersion: 0 });
  }
  owner = login(1);
  other = login(2);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

afterAll(async () => {
  server.close();
  await once(server, 'close');
  getDb().close();
  vi.unstubAllEnvs();
});

async function call(token: string, method: string, path: string, body?: unknown, key?: string, cookie?: string) {
  const response = await http(base + path, {
    method, headers: {
      'Content-Type': 'application/json',
      ...(token && { Authorization: 'Bearer ' + token }),
      ...(cookie && { Cookie: 'token=' + cookie }),
      ...(key && { 'Idempotency-Key': key }),
    },
    body: JSON.stringify(body),
  });
  const data = response.headers.get('content-type')?.includes('text/csv') ? await response.text() : await response.json();
  return { status: response.status, data, headers: response.headers };
}

async function grant(access: 'read' | 'write' = 'write', account = owner) {
  const result = await call(account, 'POST', '/tokens', { currentPassword, name: 'Test agent', access });
  expect(result.status).toBe(201);
  return result.data as { token: { id: number }; secret: string };
}

function runSkill(env: Record<string, string>, args: string[], input?: unknown) {
  const script = fileURLToPath(new URL('../../../skills/fareloch/scripts/fareloch.mjs', import.meta.url));
  return new Promise<{ stdout: string; stderr: string; code: number }>((resolve) => {
    const child = execFile(process.execPath, [script, ...args], {
      env: { FARELOCH_API_BASE: base, ...env },
    }, (error, stdout, stderr) => {
      resolve({ stdout, stderr, code: error ? 1 : 0 });
    });
    child.stdin!.end(JSON.stringify(input));
  });
}

it('uses FARELOCH_API_TOKEN first and falls back to FARELOCH_TOKEN only when missing or empty', async () => {
  const { secret: primary } = await grant('read');
  const { secret: legacy } = await grant('read', other);
  const profile = ['GET', '/auth/me'];
  for (const [env, account] of [
    [{ FARELOCH_API_TOKEN: primary }, 1],
    [{ FARELOCH_TOKEN: legacy }, 2],
    [{ FARELOCH_API_TOKEN: primary, FARELOCH_TOKEN: legacy }, 1],
    [{ FARELOCH_API_TOKEN: '', FARELOCH_TOKEN: legacy }, 2],
  ] as const) {
    const result = await runSkill(env, profile);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout).user.id).toBe(account);
  }
  const rejected = await runSkill({ FARELOCH_API_TOKEN: 'invalid', FARELOCH_TOKEN: legacy }, profile);
  expect(rejected.code).toBe(1);
  expect(rejected.stderr).toContain('HTTP 401');
  const missing = await runSkill({}, profile);
  expect(missing.code).toBe(1);
  expect(missing.stderr).toContain('FARELOCH_API_TOKEN');
  expect(missing.stderr).toContain('FARELOCH_TOKEN');
});

it('runs the installable skill against a private recipe and safely retries lunch', async () => {
  const { secret } = await grant();
  function run(args: string[], input?: unknown, token = secret) {
    return runSkill({ FARELOCH_API_TOKEN: token }, args, input);
  }
  await call(secret, 'POST', '/recipes', {
    name: 'Salmon rice bowl', totalServings: 1, manualCalories: 640, manualProteinG: 38,
  });
  const search = await run(['GET', '/foods/search?q=salmon&includeLogFood=true&savedOnly=true']);
  const recipeId = JSON.parse(search.stdout).recipes[0].id;
  const readOnly = await grant('read');
  const preview = await run(['POST', '/nutrition/preview', '--json'], { recipeId, quantity: 1 }, readOnly.secret);
  expect(JSON.parse(preview.stdout).totals.proteinG).toBe(38);
  expect(preview.stderr).toBe('');

  const args = ['POST', '/meals', '--json'];
  const lunch = { date, mealType: 'lunch', recipeId, servings: 1 };
  const denied = await run(args, lunch, readOnly.secret);
  expect(denied.code).toBe(1);
  expect(denied.stderr).toContain('HTTP 403');
  expect(denied.stderr).not.toContain(readOnly.secret);
  const first = await run(args, lunch);
  expect(first.code).toBe(0);
  const key = first.stderr.match(/^Idempotency-Key: ([\da-f-]+)\n$/)?.[1];
  expect(key).toBeTruthy();
  const retry = await run([...args, '--key', key!], lunch);
  expect(JSON.parse(retry.stdout)).toEqual(JSON.parse(first.stdout));
  const dashboard = JSON.parse((await run(['GET', '/dashboard/' + date])).stdout);
  expect(dashboard.totals.proteinG).toBe(38);
  expect(dashboard.remaining.proteinG).toBe(dashboard.targets.proteinG - 38);
  for (const path of ['//other.test/meals', '/meals/../tokens', '/tokens']) {
    const result = await run(['GET', path]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('tracking path');
  }
}, 15_000);

it('issues a secret once, confirms the current password and records only a digest and metadata', async () => {
  const name = 'Automation';
  expect((await call('', 'GET', '/tokens')).status).toBe(401);
  expect((await call(owner, 'POST', '/tokens', { name, currentPassword: 'incorrect' })).status).toBe(403);
  for (const changes of [{ name: ' ' }, { access: 'admin' }, { expiresInDays: 0 }, { expiresInDays: 31 }]) {
    expect((await call(owner, 'POST', '/tokens', { name, currentPassword, ...changes })).status).toBe(400);
  }
  const created = await call('', 'POST', '/tokens', { name, currentPassword, userId: 2 }, undefined, owner);
  expect(created.status).toBe(201);
  const { token, secret } = created.data;
  expect(created.headers.get('cache-control')).toContain('no-store');
  expect(secret).toMatch(/^fl_[\w-]{43}$/);
  expect(token).toMatchObject({ name, access: 'read', lastUsedAt: null });
  expect(Date.parse(token.expiresAt) - Date.parse(token.createdAt)).toBe(90 * 86400000);
  const row = getDb().prepare('SELECT * FROM api_tokens').get();
  expect(row).toMatchObject({ user_id: 1, digest: expect.stringMatching(/^[a-f0-9]{64}$/) });
  expect(JSON.stringify(row)).not.toContain(secret);
  expect((await call(secret, 'GET', '/auth/me', undefined, undefined, other)).data.user.id).toBe(1);
  expect((await call('', 'GET', '/auth/me', undefined, undefined, secret)).status).toBe(401);
  const listed = await call(owner, 'GET', '/tokens');
  expect(listed.headers.get('cache-control')).toContain('no-store');
  expect(listed.data.tokens).toEqual([{ ...token, lastUsedAt: expect.any(String) }]);
  expect(listed.data.tokens[0]).not.toHaveProperty('digest');
  expect(JSON.stringify(listed.data)).not.toContain(secret);
  expect((await call(other, 'GET', '/tokens')).data.tokens).toEqual([]);
  expect((await call(other, 'DELETE', '/tokens/' + token.id)).status).toBe(404);
});

it('keeps account security owner-only even with a valid cookie, and logout preserves API access', async () => {
  const { secret, token } = await grant();
  for (const [method, path] of [
    ['POST', '/tokens'], ['GET', '/tokens'], ['DELETE', '/tokens/' + token.id],
    ...['register', 'login', 'logout', 'change-password', 'resend-verification', 'verify-email',
      'forgot-password', 'reset-password'].map(action => ['POST', '/auth/' + action]),
  ]) {
    expect((await call(secret, method, path, undefined, undefined, owner)).status, path).toBe(403);
  }
  expect((await call(owner, 'POST', '/auth/logout')).status).toBe(200);
  expect((await call(owner, 'GET', '/auth/me')).status).toBe(401);
  expect((await call(secret, 'GET', '/auth/me')).status).toBe(200);
});

it.each(['change-password', 'reset-password'])('revokes only the affected account’s tokens on %s', async action => {
  const a = await grant();
  const b = await grant('read');
  const c = await grant('read', other);
  const password = 'replacement-test-password';
  getDb().prepare(`INSERT INTO password_reset_tokens (user_id, token, expires_at) VALUES (1, 'reset', '2099-01-01')`).run();
  const result = action === 'change-password'
    ? await call(owner, 'POST', '/auth/change-password', { currentPassword, newPassword: password })
    : await call('', 'POST', '/auth/reset-password', { token: 'reset', password });
  expect(result.status).toBe(200);
  for (const t of [a, b]) expect((await call(t.secret, 'GET', '/auth/me')).status).toBe(401);
  expect((await call(c.secret, 'GET', '/auth/me')).status).toBe(200);
});

it('rejects expired or revoked credentials on optional routes too and never falls back to the cookie', async () => {
  const a = await grant();
  const b = await grant();
  expect((await call(owner, 'DELETE', '/tokens/' + a.token.id)).status).toBe(200);
  expect((await call(b.secret, 'GET', '/auth/me')).status).toBe(200);
  getDb().prepare("UPDATE api_tokens SET expires_at = '2000-01-01'").run();
  for (const credential of [a.secret, b.secret]) {
    for (const path of ['/auth/me', '/foods/search?q=r&savedOnly=true', '/foods/barcode/12']) {
      expect((await call(credential, 'GET', path, undefined, undefined, owner)).status).toBe(401);
    }
  }
});

it('allows read-only reports and previews but never saves an uncached barcode', async () => {
  const { secret } = await grant('read');
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ status: 1, product: {
    product_name: 'Peas', nutriments: { 'energy-kcal_100g': 90 },
  } })));
  const result = await call(secret, 'GET', '/foods/barcode/123456789');
  expect(result.data.food).toMatchObject({ name: 'Peas', calories: 90, fat_g: 0, not_known: 'carbs_g,protein_g,fat_g,fiber_g,sugar_g' });
  expect(result.data.food.id).toBeUndefined();
  expect(getDb().prepare('SELECT * FROM foods').all()).toEqual([]);
  expect((await call(secret, 'POST', '/nutrition/preview', { proteinG: 5 })).data.totals.calories).toBe(20);
  for (const path of ['/auth/me', '/weight/export/csv', '/meals/export/csv', '/phase-presets', '/dashboard/2027-01-01']) {
    expect((await call(secret, 'GET', path)).status).toBe(200);
  }
  for (const [method, path] of [
    ['POST', '/foods'], ['POST', '/meals/quick'], ['PUT', '/auth/me'], ['DELETE', '/recipes/1'],
    ['PUT', '/workout-days/2027-01-01'], ['PUT', '/daily-checks/2027-01-01'], ['POST', '/weight'],
    ['PUT', '/phase-presets/maintenance'],
  ]) expect((await call(secret, method, path, {})).status).toBe(403);
});

const date = '2027-01-01';
const snack = { date, mealType: 'snack', name: 'Apple', carbsG: 20 };

it('tells an agent which numbers nobody knows, in candidates, saved foods, recipes and previews', async () => {
  const { secret: token } = await grant();
  const candidate = {
    name: 'Mystery bar', source: 'openfoodfacts', sourceId: '000000000017', servingSize: 40, servingUnit: 'g',
    calories: null, carbsG: 20, proteinG: 3, fatG: null, fiberG: null, sugarG: 9,
  };
  const saved = await call(token, 'POST', '/foods/save-external', candidate);
  expect(saved.status).toBe(200);
  expect(saved.data.food).toMatchObject({ calories: 0, carbs_g: 20, not_known: 'calories,fat_g,fiber_g' });
  const foodId = saved.data.food.id;
  const preview = async (body: object) => (await call(token, 'POST', '/nutrition/preview', body)).data.notKnown;
  expect(await preview({ foodId })).toEqual(['calories', 'fatG']);
  expect(await preview({ ingredients: [{ foodId }] })).toEqual(['calories', 'fatG']);
  expect(await preview({ calories: 90, ingredients: [{ foodId }] })).toEqual([]);
  expect(await preview({ carbsG: 10 })).toEqual([]);
  const { recipe } = (await call(token, 'POST', '/recipes', { name: 'Mystery plate', ingredients: [{ foodId }] })).data;
  expect(await preview({ recipeId: recipe.id })).toEqual(['calories', 'fatG']);
  expect((await call(token, 'GET', '/recipes')).data.recipes[0].ingredientsNotKnown).toBe(true);

  const made = await call(token, 'POST', '/foods', { name: 'Toast', carbsG: 10, proteinG: 2, fatG: 1 });
  expect(made.data.food).toMatchObject({ calories: 57, not_known: null });
});

it('commits writes and replay results together, isolates keys by token and expires them', async () => {
  const { secret, token } = await grant();
  const second = await grant();
  const post = () => call(secret, 'POST', '/meals/quick', snack, 'same');
  const [a, b] = await Promise.all([post(), post()]);
  expect(a.status).toBe(200);
  expect(a.data).toEqual(b.data);
  expect(a.data.meal.calories).toBe(80);
  expect((await call(secret, 'POST', '/meals/quick', { ...snack, carbsG: 10 }, 'same')).status).toBe(409);
  expect((await call(secret, 'POST', '/meals/quick', snack, 'a'.repeat(129))).status).toBe(400);
  expect((await call(secret, 'DELETE', '/meals/' + a.data.meal.id, undefined, 'same')).status).toBe(409);
  expect((await call(second.secret, 'POST', '/meals/quick', snack, 'same')).data.meal.id).not.toBe(a.data.meal.id);
  expect((await call(secret, 'GET', '/meals/' + date)).data.meals).toHaveLength(2);
  getDb().prepare('UPDATE api_write_results SET expires_at = 0 WHERE token_id = ?').run(token.id);
  expect((await post()).data.meal.id).not.toBe(a.data.meal.id);
  expect((await call(owner, 'DELETE', '/tokens/' + token.id)).status).toBe(200);
  expect(getDb().prepare('SELECT token_id FROM api_write_results').all()).toEqual([{ token_id: second.token.id }]);
});

it('rolls back an accepted meal when its retry result cannot be saved', async () => {
  const { secret } = await grant();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  getDb().exec("CREATE TRIGGER fail_result BEFORE INSERT ON api_write_results BEGIN SELECT RAISE(ABORT, 'failed'); END");
  try {
    expect((await call(secret, 'POST', '/meals/quick', snack, 'retry')).status).toBe(500);
    expect((await call(secret, 'GET', '/meals/' + date)).data.meals).toEqual([]);
  } finally {
    getDb().exec('DROP TRIGGER fail_result');
  }
  expect((await call(secret, 'POST', '/meals/quick', snack, 'retry')).status).toBe(200);
});

it('runs the signed-in tracking workflows on the owner’s account', async () => {
  const { secret } = await grant();
  const request = async (method: string, path: string, body?: unknown) => {
    const result = await call(secret, method, path, body);
    expect(result.status, path).toBe(200);
    return result.data;
  };
  const profile = await request('PUT', '/auth/me', { currentWeightLbs: 200, targetWaistInches: 32 });
  expect(profile.user.currentWeightLbs).toBe(200);
  const { presets } = await request('GET', '/phase-presets');
  expect(presets).toHaveLength(3);
  const { user } = await request('PUT', '/phase-presets/maintenance');
  expect(user).toMatchObject({ targetCalories: 3000, workoutTargetCalories: 3300 });
  expect((await call(secret, 'PUT', '/phase-presets/invalid')).status).toBe(400);
  await request('PUT', '/workout-days/' + date, { isWorkoutDay: true });
  await request('PUT', '/daily-checks/' + date, { key: 'creatine', checked: true });
  const { food } = await request('POST', '/foods/save-external', {
    name: 'Oats', servingSize: 100, servingUnit: 'g', source: 'usda', sourceId: '101',
    calories: 400, carbsG: 60, proteinG: 20, fatG: 5, measures: [{ label: 'cup', gramWeight: 50 }],
  });
  const foodId = food.id;
  const preview = await request('POST', '/nutrition/preview', { foodId, measure: 'cup', quantity: 3 });
  expect(preview).toMatchObject({ servings: 1.5, unitLabel: 'cup', unitScale: 0.5, totals: { calories: 600 } });
  const { meal } = await request('POST', '/meals', {
    date, mealType: 'breakfast', foodId, servings: preview.servings, unitLabel: preview.unitLabel, unitScale: preview.unitScale,
  });
  expect(meal.calories).toBe(600);
  const updated = await request('PUT', '/meals/' + meal.id, { servings: 2 });
  expect(updated.meal).toMatchObject({ calories: 800, protein_g: 40 });
  const draft = { totalServings: 2, ingredients: [{ foodId, servings: 1 }, { foodId, servings: 2 }] };
  const recipePreview = await request('POST', '/nutrition/preview', draft);
  expect(recipePreview.perServing.calories).toBe(600);
  const { recipe, summary } = await request('POST', '/recipes?includeSummary=true', { name: 'Oat bars', ...draft });
  expect(summary.perServing).toEqual(recipePreview.perServing);
  const search = await request('GET', '/foods/search?q=oat&includeLogFood=true&savedOnly=true');
  expect(search).toMatchObject({ entered: [{ id: foodId }], recipes: [{ id: recipe.id }], foods: [], external: [] });
  const { meal: bar } = await request('POST', '/meals', { date, mealType: 'snack', recipeId: recipe.id });
  expect(bar.calories).toBe(600);
  await request('PUT', '/recipes/' + recipe.id, { manualCalories: 800 });
  expect((await request('POST', '/nutrition/preview', { recipeId: recipe.id })).perServing.calories).toBe(400);
  expect((await request('PUT', '/meals/' + bar.id, { servings: 2 })).meal.calories).toBe(1200);
  const dashboard = await request('GET', '/dashboard/' + date);
  expect(dashboard).toMatchObject({
    isWorkoutDay: true, checks: ['creatine'], targets: { calories: 3300 }, perMeal: { calories: 825 },
    totals: { calories: 2000 }, remaining: { calories: 1300 },
  });
  expect(dashboard.groups[0]).toMatchObject({ status: 'partial', proteinHit: false });
  expect(dashboard.groups[1].entries).toEqual([]);
  expect((await call(other, 'GET', '/dashboard/' + date)).data.totals.calories).toBe(0);
  expect((await call(other, 'POST', '/nutrition/preview', { foodId })).status).toBe(404);
  expect((await call(other, 'POST', '/nutrition/preview', { recipeId: recipe.id })).status).toBe(404);
  expect((await request('GET', '/meals/export/csv'))).toContain('Oat bars');
  expect((await request('POST', '/meals/copy', { fromDate: date, toDate: '2027-01-02' })).copied).toBe(2);
  const { log } = await request('POST', '/weight', { date, time: '08:00', weightLbs: 199, waistInches: 33 });
  const history = await request('GET', '/weight?includeSummary=true');
  expect(history).toMatchObject({ aboveCeiling: true, trend: { currentMeanLbs: 199, weeklyChangeLbs: null } });
  await request('PUT', '/weight/' + log.id, { waistInches: 31 });
  expect((await request('GET', '/weight?includeSummary=true')).aboveCeiling).toBe(false);
  await request('DELETE', '/weight/' + log.id);
});

it('checks the permission of every documented operation through the mounted API', async () => {
  const { data: spec, status } = await call('', 'GET', '/openapi.json');
  expect(status).toBe(200);
  expect(spec.security).toEqual([{ apiToken: [] }]);
  const { secret } = await grant('read');
  const writer = await grant();
  const ids = new Set<string>();
  const food = await call(owner, 'POST', '/foods', { name: 'Tea', barcode: '12345' });
  const recipe = await call(owner, 'POST', '/recipes', { name: 'Tea' });
  expect(food.status).toBe(200);
  for (const [path, methods] of Object.entries(spec.paths)) {
    const url = path.replace(/\{(date|startDate|endDate)\}/g, date).replace('{phase}', 'maintenance')
      .replace('{code}', '12345').replace('{id}', String(recipe.data.recipe.id))
      + (path === '/foods/search' ? '?q=tea&savedOnly=true' : '');
    for (const [verb, op] of Object.entries(methods as Record<string, { operationId: string; 'x-fareloch-access': string }>)) {
      expect(ids.has(op.operationId)).toBe(false);
      ids.add(op.operationId);
      const method = verb.toUpperCase();
      const write = op['x-fareloch-access'] === 'write';
      const result = await call(secret, method, url, path === '/nutrition/preview' ? { calories: 80 } : undefined);
      expect(result.status, method + ' ' + path).toBe(write ? 403 : 200);
      if (write) {
        const keyed = await call(writer.secret, method, url, {}, 'invalid key');
        expect(keyed.status, method + ' ' + path).toBe(400);
        expect(keyed.data.error).toBe('Invalid Idempotency-Key.');
      }
    }
  }
  expect(ids.size).toBe(38);
});

it('rejects invalid agent edits and missing references without partial changes', async () => {
  const { secret } = await grant();
  const { food } = (await call(other, 'POST', '/foods', { name: 'Private' })).data;
  const { recipe } = (await call(other, 'POST', '/recipes', { name: 'Private' })).data;
  for (const input of [{ foodId: food.id }, { recipeId: recipe.id }]) {
    expect((await call(secret, 'POST', '/meals', { date, mealType: 'snack', ...input })).status).toBe(404);
  }
  expect((await call(secret, 'GET', '/meals/' + date)).data.meals).toEqual([]);
  const { recipe: own } = (await call(secret, 'POST', '/recipes', { name: 'Saved', manualCalories: 120 })).data;
  const path = '/recipes/' + own.id;
  expect((await call(secret, 'PUT', path, { name: 'Modified', ingredients: [{ foodId: food.id }] })).status).toBe(404);
  expect((await call(secret, 'PUT', path, { manual_calories: 88 })).status).toBe(400);
  expect((await call(secret, 'GET', path)).data.recipe).toMatchObject({ name: 'Saved', manual_calories: 120 });
  expect((await call(secret, 'POST', '/meals/quick', { ...snack, date: '2027-02-30' })).status).toBe(400);
  expect((await call(secret, 'PUT', '/auth/me', { email: 'unexpected@example.test' })).status).toBe(400);
  expect((await call(secret, 'PUT', '/daily-checks/no', { key: 'creatine', checked: true })).status).toBe(400);
  expect((await call(secret, 'POST', '/meals', { date, mealType: 'snack', servings: -2, foodId: 1 })).status).toBe(400);
});
