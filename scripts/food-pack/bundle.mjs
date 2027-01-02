#!/usr/bin/env node
// Builds the runtime as one plain script for a page with no build step and no service worker.
// node scripts/food-pack/bundle.mjs --out food-pack.js
//   <script src="food-pack.js"></script>
//   <script>const pack = FarelochFoodPack.createFoodPack({ baseUrl: 'foods-pack/' });</script>
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { build } from 'esbuild';

const source = fileURLToPath(new URL('../../src/food-pack/', import.meta.url));

export async function bundle() {
  const shared = { bundle: true, minify: true, format: 'iife', target: 'es2020', write: false, legalComments: 'none', logLevel: 'warning' };
  const worker = await build({ ...shared, entryPoints: [`${source}worker.ts`] });
  const page = await build({
    ...shared,
    entryPoints: [`${source}standalone.ts`],
    define: { FOOD_PACK_WORKER_SOURCE: JSON.stringify(worker.outputFiles[0].text), 'import.meta.url': 'document.baseURI' },
  });
  return page.outputFiles[0].text;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { out: { type: 'string', default: 'food-pack.js' } } });
  const script = await bundle();
  mkdirSync(dirname(resolve(values.out)), { recursive: true });
  writeFileSync(values.out, script);
  console.log(`${values.out}: ${script.length} bytes`);
}
