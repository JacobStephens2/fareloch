// Open Food Facts full JSONL export (stdin, gzip) -> per US barcode what the CSV export leaves out:
// where the record came from, which numbers are only estimates, numbers given "as prepared", photo ids,
// when each photo was uploaded and when the numbers were last edited.
// usage: node 1b-openfoodfacts-sources.mjs <out.jsonl> < openfoodfacts-products.jsonl.gz
import { createGunzip } from 'node:zlib';
import { lineBatches, JsonlWriter } from './io.mjs';

const US = Buffer.from('"en:united-states"');
const NAMES = { 'energy-kcal': 'kcal', 'energy-kj': 'kj', carbohydrates: 'carbs', proteins: 'protein', fat: 'fat', fiber: 'fibre', sugars: 'sugar', polyols: 'polyols', alcohol: 'alcohol' };
const out = new JsonlWriter(process.argv[2]);
let rows = 0;
let kept = 0;
for await (const lines of lineBatches(process.stdin.pipe(createGunzip({ chunkSize: 1 << 20 })))) {
  for (const line of lines) {
    rows++;
    if (line.indexOf(US) === -1) continue;
    let p;
    try { p = JSON.parse(line.toString('utf8')); } catch { continue; }
    if (!p.countries_tags?.includes('en:united-states')) continue;
    const o = { code: p.code, tags: (p.data_sources_tags ?? []).filter((t) => t !== 'databases'), modified: p.last_modified_t, by: p.last_modified_by ?? null, per: p.nutrition_data_per ?? null };
    const agg = p.nutrition?.aggregated_set;
    if (agg?.nutrients) {
      o.prep = agg.preparation ?? null;
      o.from = {};
      for (const [k, name] of Object.entries(NAMES)) if (agg.nutrients[k]) o.from[name] = agg.nutrients[k].source ?? '?';
    }
    if (p.nutrition?.input_sets) {
      o.inputs = p.nutrition.input_sets.filter((s) => s.source !== 'estimate').map((s) => ({
        source: s.source, per: s.per, prep: s.preparation,
        n: Object.fromEntries(Object.entries(NAMES).filter(([k]) => typeof s.nutrients?.[k]?.value === 'number').map(([k, name]) => [name, s.nutrients[k].value])),
      })).filter((s) => Object.keys(s.n).length);
      if (!o.inputs.length) delete o.inputs;
      // Only newer edits carry a date of their own.
      const edited = Math.max(0, ...p.nutrition.input_sets.filter((s) => s.source === 'packaging').map((s) => Number(s.last_updated_t) || 0));
      if (edited) o.edited = edited;
    }
    const nu = p.nutriments ?? {};
    const prepared = {};
    for (const [k, name] of Object.entries(NAMES)) if (typeof nu[`${k}_prepared_100g`] === 'number') prepared[name] = nu[`${k}_prepared_100g`];
    if (Object.keys(prepared).length) o.prepared = prepared;
    const images = p.images ?? {};
    o.photos = Object.keys(images.uploaded ?? images).filter((k) => /^\d+$/.test(k)).map(Number);
    const uploaded = images.uploaded ?? images;
    o.uploaded = o.photos.map((k) => Number(uploaded[k]?.uploaded_t) || 0);
    const pick = images.selected?.nutrition;
    const nutrition = pick ? Object.values(pick)[0]?.imgid : Object.entries(images).find(([k]) => /^nutrition/.test(k))?.[1]?.imgid;
    if (nutrition !== undefined && nutrition !== null) o.nutritionPhoto = Number(nutrition);
    await out.write(o);
    kept++;
  }
}
await out.close();
console.log(JSON.stringify({ rows, kept }));
