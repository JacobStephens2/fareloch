// Merges Open Food Facts, USDA branded foods, label readings and ordinary foods into foods.jsonl.
// usage: node 4-merge.mjs --off off.jsonl --usda usda-branded.jsonl --generic generic-clean.jsonl
//                         [--sources off-sources.jsonl] [--labels readings.jsonl]... [--exclude codes.txt]
//                         --out foods.jsonl --work <folder>
// --labels may be given several times; without it no photo is used. --exclude names
// barcodes whose readings are not used and which stay off the photo to-do list; --held-out-labels files are
// exempt from it (for scoring only). Everything else lands in <folder>.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { jsonLines, JsonlWriter } from './io.mjs';
import { hasValidCheckDigit, isScannable, normaliseGtin } from './gtin.mjs';
import { energyAgrees, explainedBy, impliedAlcohol, mayHoldSugarAlcohols, num, round, sameNumbers, trimPureFat, verdict, zerosAreReal } from './nutrition.mjs';
import { Restaurants } from './restaurant.mjs';
import { plainFood, plainServing } from './plain.mjs';
import { chooseReading, isSampleLabel, mayListNothing } from './label-choice.mjs';
import { full, labelFit, resolve } from './resolve.mjs';
import { HouseholdWeights, judgeLabel, per100, secondLook } from './label-weight.mjs';
import { cleanBrand, cleanName, isNonFood, nameKey, servingLabel, servingWeight, sharesWord, withoutBrand } from './text.mjs';
import { ServingSizes } from './serving-size.mjs';
import { Typical, UsualCalories } from './typical.mjs';

const { values: arg } = parseArgs({ options: {
  ...Object.fromEntries(['off', 'usda', 'generic', 'sources', 'exclude', 'no-weight', 'out', 'work'].map((k) => [k, { type: 'string' }])),
  labels: { type: 'string', multiple: true },
  'held-out-labels': { type: 'string', multiple: true },
} });
const stats = { why: {}, whyScans: {} };
const bump = (k, w = 0) => { stats[k] = (stats[k] ?? 0) + 1; if (w) stats[`${k} (scans)`] = (stats[`${k} (scans)`] ?? 0) + w; };
const seconds = (date) => { const t = Date.parse(date); return Number.isNaN(t) ? 0 : t / 1000; };

// ---- label readings
const heldOut = new Set(arg.exclude ? readFileSync(arg.exclude, 'utf8').split(/\s+/).filter(Boolean).map(normaliseGtin) : []);
// Readings whose weight their own measure rules out: the numbers stay, the weight does not.
const noWeight = new Set();
if (arg['no-weight']) for await (const r of jsonLines(arg['no-weight'])) noWeight.add(`${normaliseGtin(r.code)} ${r.img} ${num(r.sv)}`);
const labels = new Map(); // barcode -> every reading of it, in file order
for (const [path, sealed] of [...(arg.labels ?? []).map((p) => [p, false]), ...(arg['held-out-labels'] ?? []).map((p) => [p, true])]) {
  if (!existsSync(path)) { console.error(`no label readings at ${path}`); continue; }
  for await (const r of jsonLines(path)) {
    const key = normaliseGtin(r.code);
    if (!key) continue;
    if (!sealed && heldOut.has(key)) { bump('label readings of held-out products set aside'); continue; }
    // The reader puts a reading below 0.9 when its own arithmetic check fails.
    if (!((r.conf ?? 0) >= 0.9)) { bump('label readings below 0.9 set aside'); continue; }
    const pick = (a) => full(Object.fromEntries(['kcal', 'carbs', 'protein', 'fat', 'fibre', 'sugar'].map((k, i) => [k, typeof a?.[i] === 'number' ? a[i] : null])));
    let size = num(r.sv) > 0 ? num(r.sv) : null;
    if (size && noWeight.has(`${key} ${r.img} ${size}`)) { size = null; bump('label weights dropped: impossible for the measure'); }
    // Only a Supplement Facts panel leaves out what rounds to 0; anywhere else a number not printed is not known.
    const assumed = r.zero?.length > 0;
    if (assumed && !/^supplement/.test(r.rule ?? '')) { bump('label readings with numbers left out, not a supplement'); continue; }
    const serving = r.serving ? pick(r.serving) : null;
    const each = r.per100 ? pick(r.per100) : null;
    if (!serving && !each) { bump('label readings without numbers'); continue; }
    // "Per 100 g" columns need no weight; everything else is judged with its weight in build().
    const plain = each && (!serving || !size || size === 100);
    const item = { by: r.by, claude: r.by === 'claude', photo: r.img ?? null, taken: seconds(r.taken ?? r.date), unit: r.su === 'ml' ? 'ml' : 'g', text: r.sl ?? null, size, serving, each: plain ? each : null, portion: num(r.portion) > 0 && num(r.portion) !== 100 ? num(r.portion) : null,
      why: r.why ?? null, assumed, nothing: r.zero?.length === 4, packWeight: r.svFrom === 'net' };
    const main = plain ? each : serving;
    if (Object.values(main).every((v) => v === null)) { bump('label readings without numbers'); continue; }
    if (isSampleLabel(serving, size)) { bump('label readings of the FDA sample label set aside'); continue; }
    const others = labels.get(key);
    if (others) others.push(item); else labels.set(key, [item]);
  }
}
stats.labelReadings = labels.size;

// ---- USDA branded
const usdaUnit = (su, cat) => {
  const u = su.toLowerCase();
  if (u === 'ml' || u === 'mlt') return 'ml';
  if (u === 'g' || u === 'grm' || u === 'gm') return 'g';
  // MG, IU, MC and blank are mis-keyed: the figures are plainly grams, or ml for drinks.
  return /drink|soda|juice|water|beverage|milk$/i.test(cat ?? '') ? 'ml' : 'g';
};
const origin = new Map(); // off code -> { usda: true|false|null, guesses: [fields that are only estimates] }
if (arg.sources) {
  for await (const o of jsonLines(arg.sources)) {
    const tags = o.tags ?? [];
    const guesses = Object.entries(o.from ?? {}).filter(([, s]) => s === 'estimate').map(([k]) => k);
    origin.set(o.code, { usda: tags.some((t) => t.includes('usda')) ? true : tags.length ? false : null, guesses: guesses.length ? guesses.join(' ') : '', photos: o.photos?.length ? o.photos.join(' ') : '', photo: o.nutritionPhoto ?? null,
      edited: o.edited ?? 0, uploaded: o.uploaded?.join(' ') ?? '' });
  }
}
const usda = new Map();
const households = new HouseholdWeights();
const expected = new UsualCalories();
const words = new Map(); // how often USDA uses a word in household measures
for await (const o of jsonLines(arg.usda)) {
  const all = [o.now, ...o.older].filter((v) => ['kcal', 'carbs', 'protein', 'fat'].some((k) => v.n[k] !== 0) || zerosAreReal(o.name, o.cat, v.sv)).map((v) => ({ id: v.id, size: v.sv > 0 ? v.sv : null, unit: usdaUnit(v.su, o.cat), when: seconds(v.date), n: v.n }));
  for (const v of all) v.n = trimPureFat(v.n);
  for (const v of all) if (mayHoldSugarAlcohols(v.n, o.name)) v.n.sweetened = true;
  for (const v of all) { const drink = impliedAlcohol(v.n, o.name, o.cat); if (drink) v.n.alcohol = drink; }
  households.learn(o.household, o.now.sv);
  if (o.now.n.kcal > 0) expected.learn(nameKey(o.name, o.brand), o.now.n.kcal);
  for (const w of (o.household ?? '').toLowerCase().match(/\p{L}+/gu) ?? []) words.set(w, (words.get(w) ?? 0) + 1);
  if (!all.length) all.push({ id: o.now.id, size: o.now.sv > 0 ? o.now.sv : null, unit: usdaUnit(o.now.su, o.cat), when: 0, n: {} });
  usda.set(o.gtin, { all, name: o.name, brand: o.brand || o.owner, household: o.household, cat: o.cat, prep: o.prep });
}
stats.usdaBarcodes = usda.size;
households.settle();

// ---- Open Food Facts rows that share one barcode in different spellings
const seen = new Set();
const shared = new Set();
const sizes = new ServingSizes();
const restaurants = new Restaurants();
const unitOf = (row) => (/ml/i.test(row.serving ?? '') ? 'ml' : 'g');
const isUs = (key) => /^(0(?!0000[1-9])|1[0-3])/.test(key);
const foodWords = (row) => [...nameKey(row.name).split(' ').filter(Boolean), ...(row.cat ? [`category ${row.cat}`] : [])];
let offRows = 0;
for await (const o of jsonLines(arg.off)) {
  offRows++;
  if (o.n.kcal > 0 && isUs(normaliseGtin(o.code) ?? '')) sizes.learn(servingWeight(o.serving)?.size ?? num(o.servingQ), foodWords(o));
  restaurants.learn(o, num(o.servingQ), unitOf(o));
  const g = normaliseGtin(o.code) ?? `x${o.code}`;
  if (seen.has(g)) shared.add(g); else seen.add(g);
}
stats.offRows = offRows;
seen.clear();

/** Scan counts are worldwide. Products mostly scanned abroad must not crowd out US foods in search. */
function popularity(key, scans, tags = '') {
  const top = [...tags.matchAll(/top-country-(\w\w)-scans-(\d{4})/g)].sort((a, b) => b[2] - a[2])[0]?.[1];
  const usCode = /^(0|1[0-3])/.test(key) && !/^00000[1-9]/.test(key);
  if (top === 'us' || (usCode && (!top || top === 'ca' || top === 'pr'))) return scans;
  return Math.min(usCode ? 15 : 3, Math.ceil(scans / 10));
}

function servingOf(size, unit, label) {
  return size >= 0.1 && size <= 2000 ? { sv: round(size, 2), su: unit, sl: label } : null;
}

const work = join(arg.work, 'resolved.jsonl');
const first = new JsonlWriter(work);

// What products of one name usually hold, by every source: tells a photo of another product from a wrong entry.
const byName = new UsualCalories();
for await (const row of jsonLines(arg.off)) if (row.name && verdict(full(row.n)) === 'ok') byName.learn(nameKey(row.name, row.brands), row.n.kcal);
const oddFor = (row, u, n) => Boolean(n) && typeof n.kcal === 'number' && byName.isOdd(nameKey(row?.name ?? u?.name, row?.brands ?? u?.brand), n.kcal);

function build(key, row) {
  const scans = row?.scans ?? 0;
  const u = usda.get(key);
  let readings = labels.get(key);
  // A panel that lists nothing says less than one that does, and nothing at all about a protein shake.
  if (readings?.some((r) => r.nothing)) {
    const listed = readings.filter((r) => !r.nothing);
    readings = listed.length ? listed : mayListNothing(row?.name ?? u?.name) ? readings : null;
  }
  let label = null;
  let off = null;
  let offServing = null;
  if (row) {
    const written = servingWeight(row.serving);
    const q = num(row.servingQ);
    const size = written && (!(q > 0) || Math.abs(written.size - q) > 0.2 * Math.max(written.size, q)) ? written.size : q > 0 ? q : null;
    const unit = written?.unit ?? (/\bfl\.?\s*oz|\bcl\b|\bliters?\b|\blitres?\b/i.test(row.serving ?? '') ? 'ml' : 'g');
    offServing = size ? servingOf(size, unit, servingLabel(row.serving)) : null;
    const from = origin.get(row.code);
    const importer = /usda/.test(`${row.by ?? ''} ${row.lastBy ?? ''}`);
    const n = { ...trimPureFat(row.n) };
    if (n.kcal !== row.n.kcal || n.fat !== row.n.fat) bump('pure fat over 900 kcal from rounding trimmed', scans);
    if (from?.guesses) for (const k of from.guesses.split(' ')) if (k in n) { delete n[k]; bump(`estimates dropped: ${k}`); }
    off = { n, size, us: isUs(key), usdaMade: importer ? true : from ? from.usda : null, photo: row.imaged ?? 0 };
    if (mayHoldSugarAlcohols(n, row.name)) n.sweetened = true;
    const drink = impliedAlcohol(n, row.name, row.cats);
    if (drink) { n.alcohol = drink; bump('alcohol read from the calories', scans); }
    // Four zeros where a food cannot be zero are a blank form, not an answer.
    if ([n.kcal, n.carbs, n.protein, n.fat].every((v) => v === 0) && !zerosAreReal(row.name, row.cats, size)) {
      off.n = {};
      bump('blank forms entered as zeros', scans);
    }
  }
  const known = row && origin.get(row.code);
  const uploaded = (photo) => (known?.uploaded ? Number(known.uploaded.split(' ')[known.photos.split(' ').indexOf(String(photo))]) || 0 : 0);
  if (off) { off.short = row.code.replace(/^0+/, '').length <= 8; off.photoId = known?.photo ?? null; off.edited = known?.edited ?? 0; off.labelPhoto = uploaded(known?.photo); }
  if (readings) {
    const records = [off?.n, ...(u?.all ?? []).map((v) => v.n)].filter((n) => n && verdict(full(n)) === 'ok').map(full);
    label = chooseReading(readings.map((r) => ({ ...r, taken: r.taken || uploaded(r.photo) })), records);
    if (readings.length > 1) bump(`several readings of one barcode${label.disputed ? ', photos differ' : label.confirmed ? ', photos agree' : ''}`, scans);
    bump(label.taken ? 'label readings with a photo date' : 'label readings without a photo date', scans);
    const name = row?.name ?? u?.name;
    if (label.nothing) {
      // Fills a blank, never replaces a number.
      label.spare = secondLook({ serving: label.serving, size: label.size, text: label.text }, [...(off ? [{ n: full(off.n), size: off.size }] : []), ...(u?.all ?? []).map((v) => ({ n: full(v.n), size: v.size }))]);
      label.size = label.spare?.size ?? null;
      bump('reading: supplement panel without calories or macros', scans);
    } else if (label.each) {
      label.n = label.each;
      label.sweetened = mayHoldSugarAlcohols(label.n, name);
      if (label.sweetened) label.n.sweetened = true;
      Object.assign(label.n, explainedBy(label.n, label.why));
      const zeros = ['kcal', 'carbs', 'protein', 'fat'].every((k) => label.n[k] === 0) && !label.claude;
      label.sure = verdict(label.n) === 'ok' && !zeros && (label.claude || label.sweetened || energyAgrees(label.n, 10, 0.12));
      bump('reading: per 100 g', scans);
    } else if (label.size) {
      label.sweetened = mayHoldSugarAlcohols(per100(label.serving, label.size), name);
      label.flags = explainedBy(per100(label.serving, label.size), label.why);
      const known100 = [...(u?.all ?? []).map((v) => ({ n: full(v.n), size: v.size })), ...(off ? [{ n: full(off.n), size: off.size }, { n: null, size: servingWeight(row.serving)?.size ?? null }] : [])];
      const asRead = label.size;
      const j = judgeLabel(label, known100, households, (n) => expected.isOdd(nameKey(name, row?.brands ?? u?.brand), n.kcal));
      if (label.sweetened) j.n.sweetened = true;
      if (j.size === label.size) Object.assign(j.n, label.flags);
      // A distrusted weight must not fill gaps either; numbers that are only partly read may.
      Object.assign(label, { size: j.size, n: j.use || j.kind === 'some numbers not read' ? full(j.n) : null, sure: j.use, mark: j.mark });
      if (!j.use) {
        label.spare = secondLook({ serving: label.serving, size: asRead, text: label.text }, known100);
        label.size = label.spare?.size ?? (j.kind === 'some numbers not read' ? label.size : null);
      }
      bump(`reading: ${j.kind}${j.mark ? ', earns the mark' : ''}`, scans);
    } else {
      // No weight on the photo: the serving size another source gives turns it into numbers per 100.
      const size = off?.size ?? u?.all.find((v) => v.size)?.size;
      if (size >= 1) label.loose = full(per100(label.serving, size));
      if (label.loose && mayHoldSugarAlcohols(label.loose, name)) label.loose.sweetened = true;
      const known100 = [...(off ? [{ n: full(off.n), size: null }] : []), ...(u?.all ?? []).map((v) => ({ n: full(v.n), size: null }))];
      // By eye the numbers were right with a borrowed weight in 36 of 40 photos.
      label.spare = secondLook({ serving: label.serving, size, text: label.text }, known100);
      if (label.spare?.size) Object.assign(label, { size, unit: offServing?.su ?? u?.all.find((v) => v.size)?.unit ?? label.unit });
      bump('reading: no weight', scans);
    }
  }
  if (label?.n && off) { label.odd = oddFor(row, u, label.n); off.odd = oddFor(row, u, off.n); }
  const r = resolve({ off, usda: u?.all ?? [], label });
  const why = r.why;
  stats.why[why] = (stats.why[why] ?? 0) + 1;
  if (scans) stats.whyScans[why] = (stats.whyScans[why] ?? 0) + scans;

  const usdaServing = u ? servingOf(u.all[r.from === 'usda' ? r.version : 0].size, u.all[r.from === 'usda' ? r.version : 0].unit, servingLabel(u.household)) : null;
  // Machine reading garbles words ("1 boitle"): its label is used only when USDA uses the same words.
  const text = label?.text ? servingLabel(label.text) : null;
  const labelText = text && (label.claude || (text.toLowerCase().match(/\p{L}+/gu) ?? []).every((w) => (words.get(w) ?? 0) >= 20)) ? text : null;
  // A "per 100 g" column says nothing about the serving: take the portion printed next to it, or another source's.
  const labelSize = label?.each ? label.portion : label?.size;
  const labelServing = r.from === 'label' ? servingOf(labelSize, label.unit, labelText) : null;
  let serving = labelServing ?? (r.from === 'usda' ? usdaServing ?? offServing : offServing ?? usdaServing);
  if (r.from === 'off' && offServing && usdaServing && Math.abs(offServing.sv - usdaServing.sv) > 0.1 * offServing.sv) {
    // Where the two differ, photos side with USDA 3 to 2, unless the numbers only round well at the other.
    if ((labelFit(r.n, offServing.sv) ?? 0) <= (labelFit(r.n, usdaServing.sv) ?? 0)) serving = usdaServing;
  }
  if (!serving && labelSize) serving = servingOf(labelSize, label.unit, labelText);
  if (serving && !serving.sl) {
    const other = [offServing, usdaServing].find((s) => s?.sl && Math.abs(s.sv - serving.sv) <= 0.05 * serving.sv);
    if (other) serving = { ...serving, sl: other.sl };
  }
  let inferred = false;
  if (!serving && r.why === 'off only' && off.us) {
    const g = sizes.guess(row.n, foodWords(row));
    if (g && g.sure >= 0.8) { serving = { sv: g.size, su: usdaUnit('', row.cats), sl: null }; inferred = true; bump('serving size worked out from the numbers', scans); }
  }
  if (!serving) bump('serving size not known', scans);
  serving ??= { sv: null, su: 'g', sl: null };

  const human = row && !/usda/.test(row.lastBy ?? row.by ?? '');
  // A newer USDA name wins over a USDA import, but not one that shares no word with what we had.
  const usdaFirst = !human && !(row?.name && u?.name && cleanName(row.name) && !sharesWord(u.name, `${row.name} ${row.brands ?? ''}`));
  // A typed name that has nothing to do with USDA's name, its own brand or its own categories is a joke or a mix-up.
  const stray = human && row.name && u?.name && !sharesWord(row.name, [u.name, u.brand, row.brands, row.generic, row.cats, row.cat, u.cat].filter(Boolean).join(' '));
  if (stray) bump('typed name set aside for the USDA one', scans);
  const names = usdaFirst || stray ? [u?.name, row?.name, row?.generic] : [row.name, u?.name, row.generic, row.short];
  let name = null;
  for (const c of names) { name = cleanName(c); if (name) break; }
  const brand = cleanBrand(row?.brands) ?? cleanBrand(u?.brand) ?? cleanBrand(row?.owner);
  if (name && brand) name = withoutBrand(name, brand);
  return {
    key, code: isScannable(key, scans) ? key : null, raw: row?.code ?? null, name, brand, ...serving, inferred, n: r.n, from: r.from,
    id: r.from === 'usda' ? String(u.all[r.version].id) : row?.code ?? (u ? String(u.all[0].id) : key),
    ck: r.checked, why, scans, pop: popularity(key, scans, row?.popularity), cat: row?.cat ?? null, cats: row?.cats ?? null, ucat: u?.cat ?? null,
    quantity: row?.quantity ?? undefined,
    nonFood: isNonFood(name, row?.cats, row?.brands), imgN: row?.imgN, img: row?.img,
    differ: r.why.startsWith('differ') || undefined, read: label ? 1 : undefined,
  };
}

const rank = (r) => (verdict(full(r.n ?? {})) === 'ok' ? 1e9 : 0) + (r.name ? 1e8 : 0) + r.scans;
const held = new Map();
for await (const row of jsonLines(arg.off)) {
  const key = normaliseGtin(row.code) ?? `x${row.code}`;
  if (!usda.has(key) && !labels.has(key)) {
    const item = restaurants.settle(row, num(row.servingQ), unitOf(row), key.length <= 14 && hasValidCheckDigit(key));
    if (item) {
      bump(`restaurant import: ${item.how}`, row.scans);
      if (!item.n) { seen.add(key); continue; }
      row.n = item.n;
    }
  }
  const item = build(key, row);
  if (shared.has(key)) {
    const best = held.get(key);
    if (!best) held.set(key, item);
    else {
      const [win, lose] = rank(item) > rank(best) ? [item, best] : [best, item];
      held.set(key, { ...win, name: win.name ?? lose.name, brand: win.brand ?? lose.brand, scans: win.scans + lose.scans });
      bump('duplicate barcode rows merged');
    }
  } else await first.write(item);
  seen.add(key);
}
for (const item of held.values()) await first.write(item);
for (const key of usda.keys()) if (!seen.has(key)) { await first.write(build(key, null)); bump('barcodes only in usda'); }
await first.close();
usda.clear();
seen.clear();

// ---- typical values for plain foods without numbers
const typical = new Typical(nameKey);
const usual = new UsualCalories();
for await (const r of jsonLines(work)) if (verdict(full(r.n ?? {})) !== 'ok' && !r.nonFood) typical.want(r);
for await (const r of jsonLines(work)) if (verdict(full(r.n ?? {})) === 'ok') {
  typical.learn(r);
  if (r.name) usual.learn(nameKey(r.name, r.brand), r.n.kcal);
}
stats.typicalCheck = typical.check();

// The same product under many barcodes (pack sizes): every barcode stays, but only the most scanned
// one keeps its popularity; the others carry `dup`, the id of that one.
const twinKey = (r) => { const n = full(r.n ?? {}); return `${(r.name ?? '').toLowerCase()}|${(r.brand ?? '').toLowerCase()}|${Math.round((n.kcal ?? -1) / 10)}|${Math.round(n.carbs ?? -1)}|${Math.round(n.protein ?? -1)}|${Math.round(n.fat ?? -1)}`; };
const leader = new Map();
for await (const r of jsonLines(work)) {
  if (!r.name) continue;
  const k = twinKey(r);
  const old = leader.get(k);
  if (!old || r.pop > old[1]) leader.set(k, [r.id, r.pop]);
}

// ---- write
const out = new JsonlWriter(arg.out);
const rest = new JsonlWriter(join(arg.work, 'unrepaired.jsonl'));
const todo = [];
let written = 0;
const ordinary = new Map();
for await (const g of jsonLines(arg.generic)) { ordinary.set(g.id, g); await out.write(g); written++; bump('ordinary foods'); }
const clean = (n) => [round(n.kcal, 1), round(n.carbs, 2), round(n.protein, 2), round(n.fat, 2), round(n.fibre, 2), round(n.sugar, 2)];
for await (const r of jsonLines(work)) {
  let n = full(r.n ?? {});
  let state = verdict(n);
  let ref = null;
  if (state !== 'ok' && !r.nonFood) {
    // Plain water, salt, spices and the like need no label: 0, or the USDA record of the ordinary food.
    const plain = plainFood(r);
    const zero = plain && ['water', 'salt'].includes(plain.kind);
    const record = plain && ordinary.get(String(plain.record));
    const values = zero ? [0, 0, 0, 0, 0, 0] : record?.n;
    const contradicted = ['carbs', 'protein', 'fat', 'sugar', ...(zero ? [] : ['kcal'])].some((k) => n[k] > 0);
    if (values && contradicted) bump(`plain ${plain.kind} left alone: has numbers that do not fit`, r.scans);
    else if (values) {
      const serving = plain.sizes ? plainServing(plain, r, record) : { sv: r.sv, su: r.su, sl: r.sl, factor: 1 };
      if (serving.sv !== r.sv) { Object.assign(r, { sv: serving.sv, su: serving.su, sl: serving.sl, inferred: false }); bump('plain foods given the usual serving', r.scans); }
      n = full(Object.fromEntries(['kcal', 'carbs', 'protein', 'fat', 'fibre', 'sugar'].map((k, i) => [k, values[i] === null ? null : values[i] * serving.factor])));
      state = 'ok';
      ref = String(plain.record);
      bump(`plain ${plain.kind} filled`, r.scans);
    }
  }
  if (state !== 'ok') {
    if (!r.nonFood && !r.read && (r.imgN || r.img)) todo.push({ ...r, group: r.imgN ? 1 : 4, n: undefined, cats: undefined });
    // Counted for the report only: similar products' numbers are not this product's numbers.
    if (!r.nonFood && typical.find(r)) bump('could be estimated from similar products, left not known', r.scans);
  }
  if (state !== 'ok') {
    await rest.write({ code: r.code, name: r.name, brand: r.brand, why: r.why, scans: r.scans, n: clean(n), nonFood: r.nonFood, photo: r.imgN ? 'nutrition' : r.img ? 'other' : null });
    if (r.nonFood) { bump('left out: not food', r.scans); continue; }
    if (!r.name && state !== 'ok') { bump('left out: no name and no numbers', r.scans); continue; }
    if (state === 'impossible') n = full({});
    // Calories and macros contradict each other and nothing says which is wrong: neither is shown.
    if (state === 'inconsistent') n = full({ fibre: n.fibre, sugar: n.sugar });
    if (Object.values(n).every((v) => v === null) && !r.scans) { bump('left out: no numbers, never scanned'); continue; }
    bump(`kept as not known: ${state}`, r.scans);
  } else if (r.imgN && !r.read && !r.nonFood && (r.differ || (r.scans >= 5 && !r.ck))) todo.push({ ...r, group: r.differ ? 2 : 3, n: undefined, cats: undefined });
  if (n.fibre !== null && (n.fibre < 0 || n.fibre > n.carbs + 1.5)) n.fibre = null;
  if (n.sugar !== null && (n.sugar < 0 || n.sugar > n.carbs + 1.5)) n.sugar = null;
  const kind = (r.ucat ?? r.cat ?? '').replace(/^\w\w:/, '').replace(/-/g, ' ').toLowerCase();
  const name = r.name ?? ([r.brand, kind || (r.brand ? 'product' : '')].filter(Boolean).join(' ').replace(/^./, (c) => c.toUpperCase()) || 'Unnamed product');
  if (!r.name && state === 'ok') bump('named after brand or category', r.scans);
  const odd = state === 'ok' && r.name && usual.isOdd(nameKey(r.name, r.brand), n.kcal);
  if (odd) bump('not ranked: calories unusual for the name', r.scans);
  const first = r.name ? leader.get(twinKey(r))?.[0] ?? r.id : r.id;
  if (first !== r.id && !r.code && !r.scans) { bump('left out: same product again, without a usable barcode'); continue; }
  const food = {
    code: r.code, name, brand: r.brand, sv: r.sv, su: r.su, sl: r.sl, n: clean(n),
    src: r.from === 'usda' ? 'usda' : 'openfoodfacts', id: r.id, ck: ref ? null : r.ck, pop: first === r.id && !odd ? r.pop : 0,
  };
  if (first !== r.id) { food.dup = first; bump('same product under another barcode'); }
  if (ref) food.ref = ref; // the USDA ordinary food the numbers come from
  if (r.inferred) food.svEst = 1;
  if (n.sweetened && !energyAgrees(n)) bump('calories below the macros kept: sugar alcohols', r.scans);
  if (n.polyols > 0) food.pol = round(n.polyols, 1);
  if (n.alcohol > 0) food.alc = round(n.alcohol, 1);
  await out.write(food);
  written++;
  if (food.ck) bump(`checked: ${food.ck}`, r.scans);
}
await out.close();
await rest.close();
stats.foods = written;

// Photo work list: first what is still broken, then entries whose sources disagree, then popular ones nobody checked.
const list = new JsonlWriter(join(arg.work, 'todo.jsonl'));
todo.sort((a, b) => a.group - b.group || b.scans - a.scans);
for (const r of todo) {
  if (heldOut.has(r.key)) continue;
  const o = origin.get(r.raw);
  await list.write({
    code: r.raw ?? r.code, name: r.name, brand: r.brand, scans: r.scans, group: r.group, why: r.why, serving_size: r.sl ? `${r.sl} (${r.sv} ${r.su})` : r.sv ? `${r.sv} ${r.su}` : null,
    images: r.imgN ? [r.imgN.replace('.400.', '.full.')] : [], image_400: r.imgN ?? null, front: r.img ?? null,
    nutritionPhoto: o?.photo ?? null, photos: o?.photos ? o.photos.split(' ').map(Number) : [],
  });
  bump(`photo list group ${r.group}`, r.scans);
}
await list.close();
writeFileSync(join(arg.work, 'merge-stats.json'), JSON.stringify(stats, null, 1));
console.log(JSON.stringify(stats, null, 1));
