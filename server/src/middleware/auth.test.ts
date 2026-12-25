// @vitest-environment node
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import express from 'express';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { getDb, initDb } from '../db.js';
import { optionalAuth, requireAuth, signToken } from './auth.js';

let server: Server;
let base: string;

beforeAll(async () => {
  vi.stubEnv('JWT_SECRET', 'token-version-test-secret');
  initDb(':memory:');
  const app = express();
  app.get('/required', requireAuth, (req, res) => {
    res.json({ userId: req.user!.userId });
  });
  app.get('/optional', optionalAuth, (req, res) => {
    res.json({ userId: req.user?.userId ?? null });
  });
  server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP port');
  base = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  getDb().close();
  vi.unstubAllEnvs();
});

async function get(path: string, token?: string) {
  const response = await fetch(`${base}${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  return { status: response.status, body: await response.json() };
}

it('required and optional authentication accept a login token only while its version matches the account', async () => {
  const userId = Number(getDb().prepare(
    'INSERT INTO users (email, password_hash, first_name) VALUES (?, ?, ?)'
  ).run('match@example.com', 'hash', 'Person').lastInsertRowid);
  const current = signToken({ userId, email: 'match@example.com', firstName: 'Person', tokenVersion: 0 });
  const newer = signToken({ userId, email: 'match@example.com', firstName: 'Person', tokenVersion: 1 });

  expect(await get('/required')).toEqual({ status: 401, body: { error: 'Not authenticated' } });
  expect(await get('/required', 'not-a-token')).toEqual({ status: 401, body: { error: 'Invalid or expired token' } });
  expect(await get('/required', current)).toEqual({ status: 200, body: { userId } });
  expect(await get('/required', newer)).toEqual({ status: 401, body: { error: 'Invalid or expired token' } });

  expect(await get('/optional')).toEqual({ status: 200, body: { userId: null } });
  expect(await get('/optional', 'not-a-token')).toEqual({ status: 200, body: { userId: null } });
  expect(await get('/optional', current)).toEqual({ status: 200, body: { userId } });
  expect(await get('/optional', newer)).toEqual({ status: 200, body: { userId: null } });

  getDb().prepare('UPDATE users SET token_version = 1 WHERE id = ?').run(userId);
  expect(await get('/required', current)).toEqual({ status: 401, body: { error: 'Invalid or expired token' } });
  expect(await get('/optional', current)).toEqual({ status: 200, body: { userId: null } });
  expect(await get('/required', newer)).toEqual({ status: 200, body: { userId } });
  expect(await get('/optional', newer)).toEqual({ status: 200, body: { userId } });

  getDb().prepare('DELETE FROM users WHERE id = ?').run(userId);
  expect(await get('/required', newer)).toEqual({ status: 401, body: { error: 'Invalid or expired token' } });
  expect(await get('/optional', newer)).toEqual({ status: 200, body: { userId: null } });
});
