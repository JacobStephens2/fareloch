// USDA FoodData Central branded foods (CSV download) -> one JSON line per barcode, with every
// earlier version of its label that had different numbers.
// usage: node 2-usda-branded.mjs <FoodData_Central_branded_food_csv_DATE.zip> <out.jsonl>
import { execFileSync } from 'node:child_process';
import { lineBatches, readCsv, zipMember, JsonlWriter } from './io.mjs';
import { normaliseGtin } from './gtin.mjs';
import { num } from './nutrition.mjs';

const [, , zip, output] = process.argv;
const members = execFileSync('unzip', ['-Z1', zip], { encoding: 'utf8' }).split('\n');
const member = (name) => {
  const hit = members.find((m) => m === name || m.endsWith(`/${name}`));
  if (!hit) throw new Error(`${name} is not in ${zip}`);
  return hit;
};

const units = new Map();
await readCsv(zipMember(zip, member('nutrient.csv')), (get) => units.set(get('id'), get('unit_name').toLowerCase()));
const WANTED = { 1008: 'kcal', 1005: 'carbs', 1003: 'protein', 1004: 'fat', 1079: 'fibre', 2000: 'sugar', 1086: 'polyols', 1018: 'alcohol', 1258: 'sat', 1235: 'added', 1062: 'kj' };
const KEYS = Object.values(WANTED);
for (const [id, key] of Object.entries(WANTED)) {
  const expected = key === 'kcal' ? 'kcal' : key === 'kj' ? 'kj' : 'g';
  if (units.get(id) !== expected) throw new Error(`nutrient ${id} is in ${units.get(id)}, not ${expected}`);
}

// Pass 1: labels. Versions of one barcode are grouped; ids grow with time.
const versions = [];           // {id, date, sv, su, src}
const byGtin = new Map();      // key -> [version index]
const texts = new Map();       // key -> text of the newest version
const rowOf = new Map();       // fdc id -> version index
let unusable = 0;
await readCsv(zipMember(zip, member('branded_food.csv')), (get) => {
  const key = normaliseGtin(get('gtin_upc'));
  if (!key) { unusable++; return; }
  const id = Number(get('fdc_id'));
  const date = get('modified_date') || get('available_date');
  const v = { id, date, sv: num(get('serving_size')), su: get('serving_size_unit'), src: get('data_source') };
  const i = versions.push(v) - 1;
  rowOf.set(id, i);
  const list = byGtin.get(key);
  if (list) list.push(i); else byGtin.set(key, [i]);
  const old = texts.get(key);
  if (!old || id > old.id) {
    texts.set(key, {
      id, brand: get('brand_name'), sub: get('subbrand_name'), owner: get('brand_owner'), short: get('short_description'),
      household: get('household_serving_fulltext'), cat: get('branded_food_category'), pack: get('package_weight'),
      gone: get('discontinued_date'), prep: get('preparation_state_code'),
    });
  }
});
console.error(`labels ${versions.length}, barcodes ${byGtin.size}, unusable barcodes ${unusable}`);

// Pass 2: names of the newest versions.
const newest = new Map([...texts.values()].map((t) => [t.id, t]));
await readCsv(zipMember(zip, member('food.csv')), (get) => {
  const t = newest.get(Number(get('fdc_id')));
  if (t) { t.name = get('description'); t.published = get('publication_date'); }
});

// Pass 3: nutrients. Every field in this file is quoted and none holds a comma or a newline.
const column = new Map(Object.keys(WANTED).map((id, i) => [id, i]));
const values = new Float64Array(versions.length * KEYS.length).fill(NaN);
let head = null;
for await (const lines of lineBatches(zipMember(zip, member('food_nutrient.csv')))) {
  for (const line of lines) {
    const f = line.toString('latin1').slice(1).split('","');
    if (!head) {
      head = f;
      if (f[1] !== 'fdc_id' || f[2] !== 'nutrient_id' || f[3] !== 'amount') throw new Error(`food_nutrient.csv changed: ${f}`);
      continue;
    }
    const c = column.get(f[2]);
    if (c === undefined) continue;
    const row = rowOf.get(Number(f[1]));
    const amount = num(f[3]);
    if (row !== undefined && amount !== null) values[row * KEYS.length + c] = amount;
  }
}

const read = (i) => {
  const n = {};
  KEYS.forEach((k, c) => { const v = values[i * KEYS.length + c]; if (!Number.isNaN(v)) n[k] = v; });
  return { ...versions[i], n };
};
const out = new JsonlWriter(output);
let withHistory = 0;
for (const [gtin, list] of byGtin) {
  const all = list.map(read).sort((a, b) => b.id - a.id);
  const older = [];
  let last = all[0];
  for (const v of all.slice(1)) {
    if (JSON.stringify(v.n) !== JSON.stringify(last.n) || v.sv !== last.sv) older.push(v);
    last = v;
  }
  if (older.length) withHistory++;
  const { id, ...text } = texts.get(gtin);
  for (const k of Object.keys(text)) if (!text[k]) delete text[k];
  await out.write({ gtin, ...text, now: all[0], older });
}
await out.close();
console.log(JSON.stringify({ labels: versions.length, barcodes: byGtin.size, unusable, withHistory }));
