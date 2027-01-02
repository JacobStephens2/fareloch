#!/usr/bin/env node
// Measures a pack in Chromium: node scripts/food-pack/bench.mjs --pack folder [--rates 1,4,6] [--phrases file]
// CPU throttling does not reach workers, so throttled runs put the same engine on the page's own thread.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { serve } from './serve.mjs';

const PHRASES = `banana
egg
chicken breast
whole milk
greek yogurt
peanut butter
coca cola zero
cheerios honey nut
white rice cooked
ground beef 80/20
olive oil
cheddar cheese
sourdough bread
oat milk
protein bar chocolate
trader joe's cauliflower gnocchi
kirkland salmon
chobani strawberry
doritos cool ranch
ben and jerrys half baked
sweet potato
avocado
black beans
orange juice
turkey bacon
tortilla chips
almonds
ice cream vanilla
frozen pizza pepperoni
bananna
chiken brest
stawberry jam
cocacola
crackers and cheese
hummus red pepper
great value large white eggs
s p a c
a b c`.split('\n');

const { values } = parseArgs({ options: { pack: { type: 'string' }, rates: { type: 'string', default: '1,4,6' }, phrases: { type: 'string' }, 'no-ranges': { type: 'boolean', default: false } } });
if (!values.pack) {
  console.error('Usage: bench.mjs --pack folder [--rates 1,4,6] [--phrases file] [--no-ranges]');
  process.exit(2);
}
const { chromium } = createRequire(import.meta.url)('playwright');
const phrases = values.phrases ? readFileSync(values.phrases, 'utf8').split('\n').filter(Boolean) : PHRASES;
let offline = false;
const server = await serve({ folder: resolve(values.pack), ranges: !values['no-ranges'], offline: () => offline });
const browser = await chromium.launch();
const report = {};

const round = value => Math.round(value * 10) / 10;
function spread(times) {
  const sorted = [...times].sort((a, b) => a - b);
  const at = part => round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * part))]);
  return { count: sorted.length, p50: at(0.5), p95: at(0.95), max: at(1) };
}
async function newPage() {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(server.url);
  const session = await context.newCDPSession(page);
  return { context, page, session };
}
const start = (page, inline) => page.evaluate(inline => {
  window.bench = FarelochFoodPack.createFoodPack({ baseUrl: 'foods-pack/', ...(inline ? { startWorker() { throw new Error('inline'); } } : {}) });
}, inline);
/** Types each phrase one character at a time and waits for each answer, like a person seeing results. */
const typeAll = (page, phrases) => page.evaluate(async phrases => {
  const times = [];
  for (const phrase of phrases) {
    for (let length = 1; length <= phrase.length; length++) {
      const query = phrase.slice(0, length);
      const at = performance.now();
      const foods = await bench.search(query, 20);
      times.push({ query, ms: performance.now() - at, found: foods.length });
      await new Promise(resolve => setTimeout(resolve, 5));
    }
  }
  return times;
}, phrases);
const summary = times => ({
  ...spread(times.map(time => time.ms)),
  slowest: [...times].sort((a, b) => b.ms - a.ms).slice(0, 5).map(({ query, ms }) => `${query}: ${round(ms)}`),
});

// Before the download: what one cold phrase costs.
const cold = [];
for (const phrase of ['banana', 'chicken breast', 'greek yogurt', 'cheerios honey nut', 'kirkland salmon', 'chiken brest']) {
  const { context, page } = await newPage();
  await start(page, false);
  await page.evaluate(() => bench.status());
  const before = server.requests.length;
  const ms = await page.evaluate(async phrase => { const at = performance.now(); await bench.search(phrase, 20); return performance.now() - at; }, phrase);
  const used = server.requests.slice(before);
  const typed = server.requests.length;
  await typeAll(page, [phrase]);
  cold.push({ phrase, ms: round(ms), requests: used.length, kb: round(used.reduce((sum, request) => sum + request.bytes, 0) / 1024), extraKbTypingIt: round(server.requests.slice(typed).reduce((sum, request) => sum + request.bytes, 0) / 1024) });
  await context.close();
}
report.beforeDownload = cold;

const { context, page, session } = await newPage();
await start(page, false);
server.requests.length = 0;
const downloadMs = await page.evaluate(async () => { const at = performance.now(); await bench.download(); return performance.now() - at; });
report.download = { ms: round(downloadMs), mb: round(server.requests.reduce((sum, request) => sum + request.bytes, 0) / 1e6), files: server.requests.length };

// From here on the site is unreachable.
offline = true;
await page.reload();
await start(page, false);
report.firstSearchAfterOpen = round(await page.evaluate(async () => { const at = performance.now(); await bench.search('chicken', 20); return performance.now() - at; }));
report.worker = summary(await typeAll(page, phrases));

const codes = ['0028400071888', '028400071888', '28400071888', '5449000000439', '04963406'];
report.barcodeMs = spread(await page.evaluate(async codes => {
  const times = [];
  for (const code of codes) { const at = performance.now(); await bench.barcode(code); times.push(performance.now() - at); }
  return times;
}, codes));

for (const rate of values.rates.split(',').map(Number)) {
  await page.reload();
  await start(page, true);
  await session.send('Emulation.setCPUThrottlingRate', { rate });
  const first = await page.evaluate(async () => { const at = performance.now(); await bench.search('chicken', 20); return performance.now() - at; });
  await page.waitForTimeout(rate * 1500);
  report[`throttle${rate}x`] = { firstSearchAfterOpen: round(first), ...summary(await typeAll(page, phrases)) };
  await session.send('Emulation.setCPUThrottlingRate', { rate: 1 });
}
await session.send('HeapProfiler.collectGarbage');
const heap = await session.send('Runtime.getHeapUsage');
report.memoryMb = { heap: round(heap.usedSize / 1e6), buffers: round((heap.backingStorageSize ?? 0) / 1e6), total: round((heap.usedSize + (heap.backingStorageSize ?? 0)) / 1e6) };
await context.close();
await browser.close();
await server.close();
console.log(JSON.stringify(report, null, 2));
