// Open Food Facts CSV export -> one JSON line per product sold in the United States.
// usage: node 1-openfoodfacts.mjs <en.openfoodfacts.org.products.csv.gz> <out.jsonl>
import { gunzipLines, JsonlWriter } from './io.mjs';
import { num } from './nutrition.mjs';

const [, , input, output] = process.argv;
const US = Buffer.from('United States');
const TEXT = {
  code: 'code', name: 'product_name', generic: 'generic_name', short: 'abbreviated_product_name',
  quantity: 'quantity', brands: 'brands', owner: 'brand_owner', cat: 'main_category_en', cats: 'categories_en',
  serving: 'serving_size', servingQ: 'serving_quantity', by: 'creator', lastBy: 'last_modified_by',
  errors: 'data_quality_errors_tags', none: 'no_nutrition_data', popularity: 'popularity_tags',
  imgN: 'image_nutrition_url', img: 'image_url',
};
const NUMBERS = { scans: 'unique_scans_n', modified: 'last_modified_t', imaged: 'last_image_t', packQ: 'product_quantity' };
const NUTRIENTS = {
  kcal: 'energy-kcal_100g', kj: 'energy-kj_100g', energy: 'energy_100g', carbs: 'carbohydrates_100g',
  protein: 'proteins_100g', fat: 'fat_100g', fibre: 'fiber_100g', sugar: 'sugars_100g', polyols: 'polyols_100g',
  alcohol: 'alcohol_100g', sat: 'saturated-fat_100g', added: 'added-sugars_100g',
};

const out = new JsonlWriter(output);
const seen = new Set();
let at = null;
let width = 0;
let rows = 0;
let kept = 0;
for await (const lines of gunzipLines(input)) {
  for (const line of lines) {
    if (!at) {
      const header = line.toString('utf8').split('\t');
      width = header.length;
      at = new Map(header.map((h, i) => [h, i]));
      for (const c of [...Object.values(TEXT), ...Object.values(NUMBERS), ...Object.values(NUTRIENTS)]) {
        if (!at.has(c)) throw new Error(`column ${c} is gone from the export`);
      }
      continue;
    }
    rows++;
    if (line.indexOf(US) === -1) continue;
    const f = line.toString('utf8').split('\t');
    if (f.length !== width || !f[at.get('countries_en')].includes('United States')) continue;
    const code = f[at.get('code')];
    if (seen.has(code)) continue;
    seen.add(code);
    const o = {};
    for (const [k, c] of Object.entries(TEXT)) { const v = f[at.get(c)].trim(); if (v) o[k] = v; }
    for (const [k, c] of Object.entries(NUMBERS)) { const v = num(f[at.get(c)]); if (v !== null) o[k] = v; }
    o.n = {};
    for (const [k, c] of Object.entries(NUTRIENTS)) { const v = num(f[at.get(c)]); if (v !== null) o.n[k] = v; }
    await out.write(o);
    kept++;
  }
}
await out.close();
console.log(JSON.stringify({ rows, kept }));
