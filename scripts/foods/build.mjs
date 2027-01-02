// Builds foods.jsonl from scratch: downloads the public sources, then runs the numbered steps.
//
//   node scripts/foods/build.mjs --work <folder> [--out <foods.jsonl>] [--labels readings.jsonl]...
//                                [--exclude codes.txt] [--no-weight readings.jsonl] [--from <step number>]
//
// Needs curl and unzip, about 20 GB of disk (14 GB is the full Open Food Facts export) and 4 GB of memory, and roughly 15 minutes, most of it reading the
// full Open Food Facts export. Downloads already in <folder> are kept; delete them to refresh.
// Sources: Open Food Facts (ODbL: credit it and share a merged database alike), USDA FoodData Central (public domain).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values: arg } = parseArgs({ options: {
  work: { type: 'string' }, out: { type: 'string' }, labels: { type: 'string', multiple: true }, 'held-out-labels': { type: 'string', multiple: true }, exclude: { type: 'string' }, 'no-weight': { type: 'string' }, from: { type: 'string', default: '0' },
} });
if (!arg.work) throw new Error('--work <folder> is needed');
const here = dirname(fileURLToPath(import.meta.url));
const src = join(arg.work, 'src');
mkdirSync(src, { recursive: true });
const OFF = 'https://openfoodfacts-ds.s3.eu-west-3.amazonaws.com';
const FDC = 'https://fdc.nal.usda.gov/fdc-datasets';
// Newest files on https://fdc.nal.usda.gov/download-datasets.html as of 31 Dec 2026.
const BRANDED = 'FoodData_Central_branded_food_csv_2026-10-29.zip';
const GENERIC = ['FoodData_Central_foundation_food_json_2026-10-29.zip', 'FoodData_Central_sr_legacy_food_json_2018-04.zip', 'FoodData_Central_survey_food_json_2024-10-31.zip'];

function run(command, args, options = {}) {
  const r = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (r.status !== 0) throw new Error(`${command} ${args.join(' ')} ended with ${r.status}`);
}
function download(url, file) {
  const path = join(src, file);
  if (existsSync(path)) return path;
  for (let tries = 1; ; tries++) { // long downloads get cut off; each try goes on where the last one stopped
    const r = spawnSync('curl', ['-fsS', '-C', '-', '-o', `${path}.part`, url], { stdio: 'inherit' });
    if (r.status === 0) break;
    if (tries === 8) throw new Error(`could not download ${url}`);
    spawnSync('sleep', ['10']);
  }
  renameSync(`${path}.part`, path);
  return path;
}
const step = (n, title, work) => { if (n >= Number(arg.from)) { console.log(`== ${n}. ${title}`); work(); } };
const node = (script, ...args) => run(process.execPath, ['--max-old-space-size=6000', join(here, script), ...args]);
const at = (f) => join(src, f);

step(1, 'Open Food Facts, US products', () => node('1-openfoodfacts.mjs', download(`${OFF}/en.openfoodfacts.org.products.csv.gz`, 'products.csv.gz'), at('off.jsonl')));
step(2, 'Open Food Facts, where each record came from', () => {
  const file = download(`${OFF}/openfoodfacts-products.jsonl.gz`, 'products.jsonl.gz');
  run('sh', ['-c', '"$1" "$2" "$3" < "$4"', 'sh', process.execPath, join(here, '1b-openfoodfacts-sources.mjs'), at('off-sources.jsonl'), file]);
});
step(3, 'USDA branded foods', () => node('2-usda-branded.mjs', download(`${FDC}/${BRANDED}`, BRANDED), at('usda-branded.jsonl')));
step(4, 'USDA ordinary foods', () => {
  node('3-usda-generic.mjs', at('usda-generic.jsonl'), ...GENERIC.map((f) => download(`${FDC}/${f}`, f)));
  node('3b-generic-names.mjs', at('usda-generic.jsonl'), join(here, 'staples.txt'), at('generic.jsonl'));
});
const out = arg.out ?? join(arg.work, 'foods.jsonl');
step(5, 'merge', () => {
  node('4-merge.mjs', '--off', at('off.jsonl'), '--sources', at('off-sources.jsonl'), '--usda', at('usda-branded.jsonl'), '--generic', at('generic.jsonl'),
    ...(arg.labels ?? []).flatMap((l) => ['--labels', l]), ...(arg['held-out-labels'] ?? []).flatMap((l) => ['--held-out-labels', l]), ...(arg.exclude ? ['--exclude', arg.exclude] : []), ...(arg['no-weight'] ? ['--no-weight', arg['no-weight']] : []), '--out', `${out}.new`, '--work', arg.work);
  renameSync(`${out}.new`, out);
});
step(6, 'census', () => node('census.mjs', at('off.jsonl'), out));
