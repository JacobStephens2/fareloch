#!/usr/bin/env node
// Prints the top foods for each line of a phrases file, as JSON.
// node scripts/food-pack/query.mjs --pack folder --phrases phrases.txt [--limit 10] [--barcodes] [--online]
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { PackReader } from '../../src/food-pack/pack-reader.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    pack: { type: 'string' }, phrases: { type: 'string' }, limit: { type: 'string', default: '10' },
    barcodes: { type: 'boolean', default: false }, online: { type: 'boolean', default: false }, brief: { type: 'boolean', default: false },
  },
});
if (!values.pack) {
  console.error('Usage: query.mjs --pack folder (--phrases file | phrase ...) [--limit 10] [--barcodes] [--online] [--brief]');
  process.exit(2);
}
const folder = resolve(values.pack);
const manifest = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8'));
const files = new Map();
const reader = new PackReader(manifest, {
  // --online answers as a phone does before the download.
  local: !values.online,
  async read(file, start, end) {
    if (!files.has(file)) files.set(file, readFileSync(join(folder, manifest.files[file].name)));
    return files.get(file).subarray(start, end);
  },
});
const phrases = values.phrases ? readFileSync(values.phrases, 'utf8').split(/\r?\n/).filter(line => line.trim()) : positionals;
const answers = [];
for (const phrase of phrases) {
  const started = performance.now();
  const foods = values.barcodes ? [await reader.barcode(phrase)].filter(Boolean) : await reader.search(phrase, Number(values.limit));
  const ms = Math.round((performance.now() - started) * 10) / 10;
  if (values.brief) console.log(`${phrase} (${ms} ms)\n${foods.map(food => `   ${food.name} | ${food.brand ?? ''} | ${food.per100.calories} kcal | ${food.source} ${food.code ?? ''}`).join('\n')}`);
  else answers.push({ phrase, ms, foods });
}
if (!values.brief) console.log(JSON.stringify(answers, null, 1));
