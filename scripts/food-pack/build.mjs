#!/usr/bin/env node
// node scripts/food-pack/build.mjs --in foods.jsonl --out dist/foods-pack [--ext .bin] [--version 2026-12-31] [--file-kb headDocs=48,tailDocs=512]
import { createReadStream, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { buildPack } from './builder.mjs';

const { values } = parseArgs({
  options: {
    in: { type: 'string' }, out: { type: 'string' }, ext: { type: 'string', default: '.bin' }, version: { type: 'string' },
    'file-kb': { type: 'string', default: '' }, 'max-files': { type: 'string', default: '255' },
  },
});
if (!values.in || !values.out) {
  console.error('Usage: build.mjs --in foods.jsonl --out folder [--ext .bin] [--version name] [--file-kb part=kb,...] [--max-files 255]');
  process.exit(2);
}

async function* records() {
  let line = 0;
  for await (const text of createInterface({ input: createReadStream(values.in), crlfDelay: Infinity })) {
    line++;
    if (!text.trim()) continue;
    try {
      yield JSON.parse(text);
    } catch {
      console.warn(`Line ${line} is not JSON; skipped`);
    }
  }
}

const started = Date.now();
const log = message => console.error(`${((Date.now() - started) / 1000).toFixed(1)}s ${message}`);
const fileKb = Object.fromEntries(values['file-kb'].split(',').filter(Boolean).map(pair => {
  const [part, kb] = pair.split('=');
  return [part, Number(kb)];
}));
const { manifest, contents } = await buildPack(records(), { version: values.version, ext: values.ext, fileKb, log });
if (contents.size + 1 > Number(values['max-files'])) {
  console.error(`${contents.size + 1} files is over --max-files ${values['max-files']}; raise --file-kb`);
  process.exit(1);
}

mkdirSync(values.out, { recursive: true });
// Only files named the way this tool names them are cleared, so a wrong --out loses nothing.
for (const name of readdirSync(values.out)) {
  if (/^[a-zA-Z]+-[0-9a-f]{12}\.\w+$/.test(name) && !contents.has(name)) rmSync(join(values.out, name));
}
for (const [name, bytes] of contents) writeFileSync(join(values.out, name), bytes);
writeFileSync(join(values.out, 'manifest.json'), JSON.stringify(manifest));

const sizes = {};
for (const [section, files] of Object.entries(manifest.sections)) sizes[section] = files.reduce((sum, file) => sum + manifest.files[file].bytes, 0);
console.log(JSON.stringify({ version: manifest.version, foods: manifest.foods, files: contents.size + 1, bytes: manifest.bytes, counts: manifest.counts, sizes }, null, 2));
