import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { build } from 'vite';

// One account's credentialed API read must never reach another account through the PWA worker.
const root = fileURLToPath(new URL('../', import.meta.url));
const stage = await mkdtemp(join(tmpdir(), 'fareloch-pwa-account-cache-'));
let browser;
let server;

try {
  await build({
    root,
    configFile: join(root, 'vite.config.ts'),
    mode: 'production',
    logLevel: 'silent',
    build: { outDir: stage, emptyOutDir: true },
  });

  let apiReachable = true;
  const types = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.webp': 'image/webp' };
  server = createServer(async (request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if (pathname.startsWith('/api/')) {
      // A dropped connection is what a flaky or offline network looks like to the worker.
      if (!apiReachable) {
        request.socket.destroy();
        return;
      }
      const account = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1];
      if (account && pathname.startsWith('/api/foods/barcode/')) {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ food: { id: 1, name: `Private food of ${account}` } }));
        return;
      }
      response.writeHead(401, { 'Content-Type': 'application/json' });
      response.end('{"error":"Not authenticated"}');
      return;
    }
    const file = join(stage, pathname.endsWith('/') ? pathname + 'index.html' : pathname);
    try {
      const body = await readFile(file);
      response.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      response.end(body);
    } catch {
      response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
      response.end(await readFile(join(stage, 'index.html')));
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;

  browser = await chromium.launch({
    headless: true,
    ...(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : { channel: 'chrome' }),
  });
  const context = await browser.newContext();
  await context.route('**/*', route => route.request().url().startsWith(origin)
    ? route.continue()
    : route.fulfill({ status: 404, body: '' }));
  const page = await context.newPage();
  await page.goto(origin);
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await page.reload();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);

  // A controlled tab must still be able to leave the app shell for the public demo.
  await page.getByRole('link', { name: /Explore Fareloch/ }).click();
  await page.waitForURL(origin + '/about/');
  assert.ok(await page.evaluate(async () => (await document.fonts.load('700 32px Inter')).length > 0),
    'the public page must serve its bundled Inter font');
  await page.locator('figure img').evaluate(image => image.decode());
  await page.locator('#lunch').click();
  await page.locator('#protein').click();
  assert.match(await page.locator('#reply').innerText(), /48 g of protein/);
  await page.locator('#lunch').click();
  await page.locator('#protein').click();
  assert.match(await page.locator('#reply').innerText(), /86 g of protein/);
  await page.getByRole('navigation').getByRole('link', { name: 'Open app' }).click();
  await page.locator('#login-form').waitFor();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  console.log('PASS: the public demo is reachable from the installed app and returns to sign-in');

  const barcode = '/api/foods/barcode/012345678905';
  const readAs = account => page.evaluate(async ({ path, token }) => {
    try {
      const response = await fetch(path, { headers: { Authorization: `Bearer ${token}` }, credentials: 'include' });
      return await response.text();
    } catch (error) {
      return `network error: ${error.name}`;
    }
  }, { path: barcode, token: account });

  const first = await readAs('account-a');
  assert.match(first, /Private food of account-a/);

  // Another account signs in on the same device while the API cannot be reached.
  apiReachable = false;
  const second = await readAs('account-b');
  const stored = await page.evaluate(async path => !!(await caches.match(path)), barcode);
  console.log(JSON.stringify({ first, second, stored }, null, 2));
  assert.doesNotMatch(second, /account-a/, 'account B was served account A\'s cached barcode response');
  assert.equal(stored, false, 'the worker stored a credentialed API response in CacheStorage');
  console.log('PASS: the PWA worker neither stores nor serves one account\'s API reads to another');
} finally {
  await browser?.close();
  if (server) await new Promise(resolve => server.close(resolve));
  await rm(stage, { recursive: true, force: true });
}
