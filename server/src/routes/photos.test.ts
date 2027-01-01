// @vitest-environment node
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import express from 'express';
import cookieParser from 'cookie-parser';
import bcrypt from 'bcrypt';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { getDb, initDb } from '../db.js';
import { signToken } from '../middleware/auth.js';
import { createPhotoRouter } from './photos.js';
import { createPhotoAdminRouter } from './photo-admin.js';
import { photoProvider, type Analysis } from '../photo-provider.js';
import { photoAccess, photoMailer, photoReport, recoverPhotoRequests, reservePhoto, settlePhoto } from '../photo-usage.js';
import { mealsForDate } from '../meal-log.js';
import type { MailMessage } from '../account-auth.js';

const admin = 'admin@example.org';
const password = 'test-password';
const db = initDb(':memory:');
const food = { name: 'Basmati', unit: 'cup', quantity: 1, calories: 205, carbsG: 45, proteinG: 4, fatG: 0.5 };
const plate = [food, { ...food, name: 'Rice' }];
const usage = { input: 2000, cached: 1000, output: 200 };
const estimate = { usage, items: plate };
const now = new Date('2027-01-31T23:59:59.000Z');
const provider = { ...photoProvider(), enabled: true, analyze: vi.fn<(photo: string, context: string) => Promise<Analysis>>() };
let image: string;
let server: Server;
let base: string;
let user: string;
let key: string;
const date = '2026-11-18';
const payload = () => ({ requestId: key, image, context: 'half eaten' });
const confirmation = () => ({ requestId: key, date, mealType: 'dinner', items: plate });

beforeAll(async () => {
  vi.stubEnv('JWT_SECRET', 'photo-test');
  vi.stubEnv('PHOTO_ADMIN_EMAIL', admin);
  image = 'data:image/jpeg;base64,' + (await sharp({ create: { width: 30, height: 15, channels: 3, background: 'red' } })
    .withMetadata().jpeg().toBuffer()).toString('base64');
  const app = express();
  app.use(cookieParser());
  app.use('/api/photos', createPhotoRouter(provider, async () => {}));
  app.use('/api/photo-admin', express.json(), createPhotoAdminRouter(async () => {}));
  server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw Error();
  base = `http://127.0.0.1:${address.port}/api/`;
  user = signToken({ userId: 2, email: 'food@example.org', firstName: 'Food', tokenVersion: 0 });
});
beforeEach(() => {
  key = randomUUID();
  db.exec(`DELETE FROM photo_notices; DELETE FROM photo_usage; DELETE FROM meal_logs; DELETE FROM users;
    UPDATE photo_limits SET daily=10, monthly_cents=1000, warning_percent=80;`);
  const hash = bcrypt.hashSync(password, 4);
  db.prepare(`INSERT INTO users (id,email,first_name,password_hash,email_verified)
    VALUES (1,?,'Admin',?,1),(2,'food@example.org','Food',?,1)`).run(admin, hash, hash);
  provider.analyze.mockResolvedValue(estimate);
});
afterEach(() => { vi.restoreAllMocks(); });
afterAll(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  getDb().close();
  vi.unstubAllEnvs();
});

async function call(path: string, body?: unknown, token = user, cookie = '', method = body ? 'POST' : 'GET') {
  const res = await fetch(base + path, {
    method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }), cookie },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json(), cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '' };
}

it('keeps images out of storage and saves one reviewed plate atomically and once', async () => {
  expect((await call('photos/analyze', payload())).data.items).toEqual(plate);
  expect(mealsForDate(db, 2, date)).toHaveLength(0);
  expect((await call('photos/analyze', payload())).status).toBe(409);
  expect(provider.analyze).toHaveBeenCalledTimes(1);
  const sent = provider.analyze.mock.calls[0];
  expect((await sharp(Buffer.from(sent[0].slice(23), 'base64')).metadata()).exif).toBeUndefined();
  const saved = JSON.stringify(db.prepare('SELECT * FROM photo_usage').all());
  for (const value of ['Basmati', 'half eaten', 'base64']) expect(saved).not.toContain(value);
  expect((await call('photos/confirm', { ...confirmation(), date: '2026-02-30' })).status).toBe(400);
  expect((await call('photos/confirm', { ...confirmation(), items: [{ ...food, calories: -1 }] })).status).toBe(400);
  const other = signToken({ userId: 1, email: admin, firstName: 'Admin', tokenVersion: 0 });
  expect((await call('photos/confirm', confirmation(), other)).status).toBe(404);
  db.exec(`CREATE TEMP TRIGGER reject_rice BEFORE INSERT ON meal_logs WHEN NEW.note LIKE 'Rice%'
    BEGIN SELECT RAISE(IGNORE); END;`);
  expect((await call('photos/confirm', confirmation())).status).toBe(500);
  db.exec('DROP TRIGGER reject_rice');
  expect(mealsForDate(db, 2, date)).toHaveLength(0);
  for (let i = 0; i < 2; i++) expect((await call('photos/confirm', confirmation())).data.count).toBe(2);
  expect((await call('photos/confirm', { ...confirmation(), items: [food] })).status).toBe(409);
  const rows = mealsForDate(db, 2, date);
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({ meal_type: 'dinner', note: 'Basmati (1 cup)', food_id: null, calories: 205 });
  expect(db.prepare('SELECT * FROM foods').all()).toEqual([]);
});

it('requires a verified owner, rejects malformed images and respects disabled accounts', async () => {
  expect((await call('photos/analyze', payload(), '')).status).toBe(401);
  expect((await call('photos/analyze', payload(), 'fl_agent')).status).toBe(403);
  expect((await call('photos/analyze', { ...payload(), image: 'not a photo' })).status).toBe(400);
  expect((await call('photos/analyze', { ...payload(), image: 'x'.repeat(2100000) })).status).toBe(413);
  db.exec('UPDATE users SET email_verified=0 WHERE id=2');
  expect((await call('photos/access')).data.verified).toBe(false);
  expect((await call('photos/analyze', payload())).status).toBe(403);
  db.exec('UPDATE users SET email_verified=1; INSERT INTO photo_disabled VALUES (2)');
  expect((await call('photos/analyze', payload())).status).toBe(429);
  expect(provider.analyze).not.toHaveBeenCalled();
});

it('keeps review and confirmation available after the last daily slot, including an empty estimate', async () => {
  db.exec('UPDATE photo_limits SET daily=1');
  provider.analyze.mockResolvedValueOnce({ usage, items: [] });
  expect((await call('photos/analyze', payload())).data.items).toEqual([]);
  expect((await call('photos/access')).data.remaining).toBe(0);
  expect((await call('photos/analyze', { ...payload(), requestId: randomUUID() })).status).toBe(429);
  expect((await call('photos/confirm', confirmation())).data.count).toBe(2);
  expect(provider.analyze).toHaveBeenCalledTimes(1);
});

it('reserves before dispatch and includes outstanding and unknown charges across accounts until UTC reset', () => {
  db.exec('UPDATE photo_limits SET monthly_cents=2, daily=1');
  const id = reservePhoto(db, 2, key, provider, now);
  expect(() => reservePhoto(db, 1, key, provider, now)).toThrow(/budget/);
  expect(() => reservePhoto(db, 2, randomUUID(), provider, now)).toThrow(/Daily/);
  settlePhoto(db, id, provider, {});
  expect(photoReport(db, 1).usage[0]).toMatchObject({ outcome: 'failed', costMicros: null, reservedMicros: 15360 });
  expect(photoAccess(db, 1, provider, now).blocked).toMatch(/budget/);
  expect(photoAccess(db, 2, provider, new Date('2027-02-01T00:00:00Z')).blocked).toBeUndefined();
});

it('settles discarded estimates, retries email, excludes the admin only from individual notices and warns once', async () => {
  db.exec('UPDATE photo_limits SET monthly_cents=10, warning_percent=1');
  for (const userId of [1, 2, 2]) {
    const id = reservePhoto(db, userId, randomUUID(), provider, now);
    settlePhoto(db, id, provider, estimate);
  }
  expect(photoReport(db, 1).usage.map(row => row.costMicros)).toEqual([1725, 1725, 1725]);
  const send = vi.fn<(mail: MailMessage) => Promise<void>>().mockRejectedValueOnce(new Error('SMTP offline')).mockResolvedValue();
  const drain = photoMailer(getDb, send);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await drain();
  expect(send).toHaveBeenCalledTimes(3);
  await drain();
  await drain();
  const notices = send.mock.calls.slice(1).map(call => call[0]);
  expect(notices).toHaveLength(3);
  expect(notices[2].subject).toMatch(/budget/);
  expect(notices[1].to).toBe(admin);
  for (const value of ['food@example.org', now.toISOString(), '$0.001725', '$0.003450', '$0.005175']) {
    expect(notices[1].text).toContain(value);
  }
  expect(JSON.stringify(notices)).not.toContain('Basmati');
});

it('warns immediately when lower limits put existing usage over the warning threshold', async () => {
  const { cookie } = await call('photo-admin/login', { email: admin, password }, '');
  settlePhoto(db, reservePhoto(db, 2, key, provider, new Date()), provider, estimate);
  const limits = { daily: 10, monthlyCents: 1, warningPercent: 15 };
  expect((await call('photo-admin/limits', limits, '', cookie, 'PUT')).status).toBe(200);
  expect(db.prepare("SELECT body FROM photo_notices WHERE notice_key LIKE 'budget-%'").get())
    .toMatchObject({ body: expect.stringContaining('$0.001725 of $0.010000') });
});

it('recovers interrupted charges without another analysis and sends notices queued during delivery', async () => {
  reservePhoto(db, 2, key, provider, now);
  recoverPhotoRequests(db, provider);
  recoverPhotoRequests(db, provider);
  expect(provider.analyze).not.toHaveBeenCalled();
  const notices: MailMessage[] = [];
  const drain = photoMailer(getDb, async message => {
    notices.push(message);
    if (notices.length === 1) settlePhoto(db, reservePhoto(db, 2, randomUUID(), provider, now), provider, estimate);
  });
  await drain();
  expect(notices).toHaveLength(2);
  expect(notices[0].text).toContain('unknown, reserved $0.015360');
  expect(notices[1].text).toContain('Estimated cost: $0.001725');
});

it('separates admin sign-in, limits and logout from ordinary credentials', async () => {
  const credentials = { email: admin, password };
  expect((await call('photo-admin/report')).status).toBe(403);
  expect((await call('photo-admin/login', { email: 'food@example.org', password }, '')).status).toBe(403);
  db.exec('UPDATE users SET email_verified=0 WHERE id=1');
  expect((await call('photo-admin/login', credentials, '')).status).toBe(403);
  db.exec('UPDATE users SET email_verified=1 WHERE id=1');
  const { cookie } = await call('photo-admin/login', credentials, '');
  const report = () => call('photo-admin/report', undefined, '', cookie);
  expect((await report()).data.accounts).toHaveLength(2);
  const limits = { daily: 4, monthlyCents: 1200, warningPercent: 75 };
  expect((await call('photo-admin/limits', limits, '', cookie, 'PUT')).status).toBe(200);
  expect((await report()).data.limits).toEqual(limits);
  expect((await call('photo-admin/access', { userId: 2, disabled: true }, '', cookie, 'PUT')).status).toBe(200);
  expect((await call('photos/access')).data.blocked).toMatch(/disabled/);
  await call('photo-admin/logout', {}, '', cookie);
  expect((await report()).status).toBe(401);
  expect((await call('photos/access')).status).toBe(200);
});

it('parses structured Responses output, keeps usage for invalid estimates and never requests response storage', async () => {
  const provider = photoProvider();
  const result = (items: object[]) => Response.json({ status: 'completed',
    usage: { input_tokens: 2000, input_tokens_details: { cached_tokens: 1000 }, output_tokens: 200 },
    output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ items }) }] }],
  });
  const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(result(plate))
    .mockResolvedValueOnce(result([{ ...food, quantity: 0 }])).mockResolvedValueOnce(result([]));
  expect(await provider.analyze(image, 'half')).toEqual(estimate);
  const sent = JSON.parse(String(fetcher.mock.calls[0][1]?.body));
  expect(sent.store).toBe(false);
  expect(sent.text.format.strict).toBe(true);
  expect(await provider.analyze(image, '')).toEqual({ usage });
  expect(await provider.analyze(image, '')).toEqual({ usage, items: [] });
});
