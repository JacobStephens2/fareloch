#!/usr/bin/env node
// Runs the real thing in Chromium with small packs: worker, IndexedDB, resume, offline, upgrade, repair, removal.
// node scripts/food-pack/check-browser.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPack } from './builder.mjs';
import { serve } from './serve.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const folder = mkdtempSync(join(tmpdir(), 'food-pack-'));
const food = (i, name, pop = 0) => ({ code: String(30_000_000_000 + i).padStart(13, '0'), name, brand: `Maker ${i % 30}`, sv: 30, su: 'g', sl: null, n: [100, 10, 5, 2, null, 1], src: 'openfoodfacts', id: String(i), pop });
const foods = Array.from({ length: 5000 }, (_, i) => food(i, `${['Oat', 'Corn', 'Rice', 'Rye'][i % 4]} ${['Bars', 'Bread', 'Cakes'][i % 3]} ${i}`, i % 9 ? 0 : 2));
const fileKb = { headDocs: 4, tailDocs: 8, headIndex: 4, tailIndex: 16, codes: 4 };

async function publish(records, version, ext) {
  const { manifest, contents } = await buildPack(records, { version, ext, fileKb });
  for (const name of readdirSync(folder)) rmSync(join(folder, name));
  for (const [name, bytes] of contents) writeFileSync(join(folder, name), bytes);
  writeFileSync(join(folder, 'manifest.json'), JSON.stringify(manifest));
  return manifest;
}

const browser = await chromium.launch();
try {
  for (const [ext, ranges] of [['.bin', true], ['.wasm', false], ['.txt', false]]) {
    let offline = false;
    const first = await publish(foods, 'one', ext);
    const server = await serve({ folder, ranges, offline: () => offline, delay: 60 });
    const page = await (await browser.newContext()).newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error));
    await page.goto(server.url);
    const search = query => page.evaluate(async query => (await pack.search(query, 5)).map(food => food.name), query);
    const status = () => page.evaluate(() => pack.status());

    assert.match((await search('rye bre'))[0], /^Rye Bread/);
    assert.equal(page.workers().length, 1, 'runs in a worker');
    assert.equal((await status()).state, 'online');

    // Stop half way, reload, and finish.
    const loaded = page.waitForEvent('load');
    const stopped = await page.evaluate(() => new Promise(resolve => {
      let part = 0;
      pack.download((done, total) => { if (!part && done > total / 3) { part = done; location.reload(); } }).then(resolve, resolve);
    })).catch(() => 'reloaded');
    assert.equal(stopped, 'reloaded');
    await loaded;
    const { downloadedBytes } = await status();
    assert.ok(downloadedBytes > 0 && downloadedBytes < first.bytes, 'keeps the part it has');
    server.requests.length = 0;
    await page.evaluate(() => pack.download());
    assert.equal(server.requests.filter(request => !request.path.endsWith('.json')).reduce((sum, request) => sum + request.bytes, 0), first.bytes - downloadedBytes);

    offline = true;
    await page.reload();
    assert.match((await search('corn cakes'))[0], /^Corn Cakes/);
    assert.equal((await page.evaluate(() => pack.barcode('030000000123')))?.name, foods[123].name);
    assert.equal((await status()).state, 'ready');

    // A damaged stored file is replaced as soon as the site can be reached.
    const boot = first.files[first.sections.boot[0]].sha256;
    await page.evaluate(name => new Promise((resolve, reject) => {
      const open = indexedDB.open('fareloch-food-pack');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const change = open.result.transaction('files', 'readwrite');
        change.objectStore('files').put(new ArrayBuffer(10), name);
        change.oncomplete = () => { open.result.close(); resolve(); };
      };
    }), boot);
    await page.reload();
    assert.deepEqual(await search('corn cakes'), []);
    offline = false;
    await page.reload();
    assert.match((await search('corn cakes'))[0], /^Corn Cakes/);

    const second = await publish([...foods, food(9999, 'Zebra Wafers')], 'two', ext);
    await page.reload();
    assert.deepEqual((await status()).update, { version: 'two', bytes: second.bytes });
    assert.deepEqual(await search('zebra'), []);
    await page.evaluate(() => pack.download());
    assert.deepEqual(await search('zebra'), ['Zebra Wafers']);
    assert.equal((await status()).version, 'two');

    await page.evaluate(() => pack.remove());
    assert.equal((await status()).state, 'online');
    assert.deepEqual(errors, []);
    await page.context().close();
    await server.close();
    console.log(`ok ${ext}${ranges ? '' : ', host without ranges'}`);
  }

  // Storage refused, and workers refused.
  await publish(foods, 'one', '.bin');
  const server = await serve({ folder });
  const page = await (await browser.newContext()).newPage();
  await page.addInitScript(() => { window.Worker = class { constructor() { throw new Error('refused'); } }; Object.defineProperty(window, 'indexedDB', { value: { open() { throw new Error('refused'); } } }); });
  await page.goto(server.url);
  assert.equal(await page.evaluate(async () => (await pack.search('rye bread', 1)).length), 1);
  assert.equal(await page.evaluate(() => pack.download().then(() => 'done', error => error.code)), 'storage');
  await server.close();
  console.log('ok without storage or workers');
} finally {
  await browser.close();
  rmSync(folder, { recursive: true });
}
