// Turns food records into a pack: a folder of static files that src/food-pack reads.
import { createHash } from 'node:crypto';
import { constants, deflateRawSync } from 'node:zlib';
import { CODE_CYCLE, CODE_LENGTHS, decodeNutrient, FOOD_BIT, FOODS_PER_BLOCK } from '../../src/food-pack/food-block.ts';
import { CODES_PER_BLOCK, PackReader } from '../../src/food-pack/pack-reader.ts';
import { FLAG, PLACE, PLAIN_TIERS, REPEAT_SHAPE, shapeOf } from '../../src/food-pack/ranking.ts';
import { indexWords } from '../../src/food-pack/text.ts';
import { PACK_FORMAT, SECTIONS } from '../../src/food-pack/types.ts';

export const LICENCE = {
  text: [
    'This food database combines Open Food Facts and USDA FoodData Central.',
    'It is made available under the Open Database License (ODbL) 1.0: https://opendatacommons.org/licenses/odbl/1-0/.',
    'Any rights in individual contents of the database are licensed under the Database Contents License: https://opendatacommons.org/licenses/dbcl/1-0/.',
    'If you publish a changed version of this database, credit Open Food Facts and share it under the same licence.',
    'USDA FoodData Central data is in the public domain (CC0 1.0).',
  ].join('\n'),
  sources: [
    {
      name: 'Open Food Facts', licence: 'ODbL-1.0', url: 'https://world.openfoodfacts.org',
      attribution: 'Contains information from Open Food Facts, made available under the Open Database License (ODbL).',
    },
    {
      name: 'USDA FoodData Central', licence: 'CC0-1.0', url: 'https://fdc.nal.usda.gov',
      attribution: 'U.S. Department of Agriculture, Agricultural Research Service. FoodData Central. fdc.nal.usda.gov.',
    },
  ],
};

/**
 * Foods are numbered best tier first. Each tier adds its bonus to a match, so an exact ordinary food or popular
 * product comes before a loose match of an unknown one. The head holds every tier with `head` set.
 */
const TIERS = [
  // Everyday foods, which the foods file marks with a very high `pop`, then the rest of USDA's plain foods.
  { name: 'staple', bonus: 74, head: true },
  { name: 'ordinary', bonus: 62, head: true },
  { name: 'scans300', bonus: 60, head: true },
  { name: 'scans100', bonus: 54, head: true },
  { name: 'scans30', bonus: 46, head: true },
  { name: 'scans10', bonus: 36, head: true },
  { name: 'scans5', bonus: 28, head: true },
  { name: 'scans3', bonus: 21, head: true },
  { name: 'scans2', bonus: 15, head: true },
  { name: 'scans1', bonus: 9, head: true },
  { name: 'unscanned', bonus: 0, head: false },
  { name: 'incomplete', bonus: -45, head: false },
  // Second entries of a product, and foods with no name. They are left out of the word index.
  { name: 'barcodeOnly', bonus: 0, head: false },
];
const [STAPLE, ORDINARY, UNSCANNED, INCOMPLETE, BARCODE_ONLY] = ['staple', 'ordinary', 'unscanned', 'incomplete', 'barcodeOnly'].map(name => TIERS.findIndex(tier => tier.name === name));
/** For USDA entries that are really a brand's product. */
const BRANDED_DISH = TIERS.findIndex(tier => tier.name === 'scans3');
const STAPLE_SCANS = 1000;
const SCAN_TIERS = [300, 100, 30, 10, 5, 3, 2, 1].map((least, i) => [least, PLAIN_TIERS + i]);

/** Words that say little about which food it is; they count nothing toward the length of a name. */
const MINOR_WORDS = new Set(indexWords([
  'raw fresh whole plain cooked prepared regular all commercial only meat flesh nfs ns as to not specified type types varieties variety',
  'unspecified broiler broilers fryer fryers boneless skinless organic natural premium original classic brand grade large medium small',
  'oz lb g kg ml ct count pack value size from or a an usda choice foods food co inc company llc the no added unprepared',
].join(' ')));

/** USDA files many foods under a group first: "Fish, tuna, raw" is a tuna. */
const GROUPS = new Set([
  'fish', 'beef', 'nuts', 'seeds', 'cheese', 'crustaceans', 'mollusks', 'spices', 'cereals', 'cereals ready-to-eat', 'vegetables',
  'beverages', 'alcoholic beverage', 'alcoholic beverages', 'fast foods', 'fast food', 'restaurant', 'game meat',
]);

/** Splits a name into the words that head it and the words that qualify it, leaving out filler and the brand. */
function nameParts(food, brandWords) {
  const text = food.name.replace(/,?\s*\b(?:NS as to|not specified as to)[^,;]*/gi, '').replace(/,(?=\d)/g, '');
  const telling = words => words.filter(word => !MINOR_WORDS.has(word) && !brandWords.has(word) && !/^\d+$/.test(word));
  const segments = text.split(/\s*[,;(]\s*/).filter(Boolean);
  while (segments.length > 1 && (GROUPS.has(segments[0].toLowerCase()) && telling(indexWords(segments[1])).length || !telling(indexWords(segments[0])).length)) segments.shift();
  const first = indexWords(segments[0] ?? food.name);
  // "Oreo Original" by Oreo has nothing but the brand to be headed by.
  const heading = [telling(first), first.filter(word => !MINOR_WORDS.has(word)), first].find(words => words.length) ?? [];
  return {
    heading,
    qualifying: telling(indexWords(segments.slice(1).join(' '))),
  };
}

const DEFAULT_FILE_BYTES = { headIndex: 64, headDocs: 128, prefixes: 32, tailIndex: 256, tailDocs: 256, codes: 64 };

export class Writer {
  bytes = Buffer.allocUnsafe(1 << 16);
  length = 0;
  room(extra) {
    if (this.length + extra <= this.bytes.length) return;
    const larger = Buffer.allocUnsafe(Math.max(this.bytes.length * 2, this.length + extra));
    this.bytes.copy(larger, 0, 0, this.length);
    this.bytes = larger;
  }
  byte(value) {
    this.room(1);
    this.bytes[this.length++] = value;
  }
  varint(value) {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error(`Cannot store ${value}`);
    while (value > 127) {
      this.byte((value % 128) | 128);
      value = Math.floor(value / 128);
    }
    this.byte(value);
  }
  raw(bytes) {
    this.room(bytes.length);
    this.bytes.set(bytes, this.length);
    this.length += bytes.length;
  }
  text(value) {
    const bytes = Buffer.from(value);
    this.varint(bytes.length);
    this.raw(bytes);
  }
  numbers(list) {
    this.varint(list.length);
    for (const value of list) this.varint(value);
  }
  /** Sorted words, each as the length it shares with the last one and the rest. */
  words(list) {
    let previous = '';
    for (const word of list) {
      let shared = 0;
      while (shared < 255 && shared < previous.length && previous[shared] === word[shared]) shared++;
      // Never cut between the two halves of a rare letter.
      if (/[\ud800-\udbff]/.test(previous[shared - 1] ?? '')) shared--;
      this.byte(shared);
      this.text(word.slice(shared));
      previous = word;
    }
  }
  done() {
    return this.bytes.subarray(0, this.length);
  }
}

export function pack(bytes, dictionary) {
  const writer = new Writer();
  writer.varint(bytes.length);
  writer.raw(deflateRawSync(bytes, { level: constants.Z_BEST_COMPRESSION, memLevel: 9, ...(dictionary?.length ? { dictionary } : {}) }));
  return Buffer.from(writer.done());
}

const amount = value => (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value < 1e5 ? value : null);
const oneLine = text => (text == null ? '' : String(text).replace(/[\s\u0000-\u001f]+/g, ' ').trim());

/** Checks one line of the foods file. Returns null for a line with no use. */
export function prepareFood(record) {
  const digits = /^\d+$/.test(record.code ?? '') ? record.code : null;
  const significant = digits?.replace(/^0+/, '') ?? '';
  const coded = significant.length > 0 && significant.length <= 14;
  const code = coded ? digits.length === 8 && significant.length <= 8 ? digits
    : digits.length === 12 ? digits : significant.length === 14 ? significant : significant.padStart(13, '0') : null;
  const name = oneLine(record.name).slice(0, 160);
  const id = String(record.id ?? record.code ?? '');
  if ((!name && !code) || !id) return null;
  const nutrients = Array.from({ length: 6 }, (_, i) => record.est ? null : amount(record.n?.[i]));
  const usda = record.src === 'usda';
  const complete = nutrients.slice(0, 4).every(value => value !== null);
  return {
    code, name, id, usda, nutrients, complete,
    scans: Number(record.pop) || 0,
    mainId: record.dup ? String(record.dup) : null,
    tier: ORDINARY,
    // Among equal ordinary foods the plainest comes first.
    order: !usda || code ? 0 : (/\b(?:raw|NFS|plain|whole)\b/.test(name) ? 0 : /\bcooked\b/.test(name) ? 10 : 200) + (/\bskin\b|\badded\b|ingredient/.test(name) ? 40 : 0) + (GROUPS.has(name.split(',')[0].toLowerCase()) ? 30 : 0) + name.length - (record.pop >= STAPLE_SCANS ? record.pop : 0),
    number: code ? Number(code) : Infinity,
    brand: oneLine(record.brand).slice(0, 80),
    serving: record.sv > 0 && record.sv < 1e5 ? Math.round(record.sv * 100) : 0,
    ml: record.su === 'ml',
    label: oneLine(record.sl).slice(0, 80),
    checked: record.ck === 'label' ? FOOD_BIT.checkedLabel : record.ck === 'sources' ? FOOD_BIT.checkedSources : 0,
    measures: (record.m ?? []).filter(([label, grams]) => oneLine(label) && grams > 0).map(([label, grams]) => `${Number(grams)} ${oneLine(label)}`),
  };
}

/** Hides second entries of a product behind the main one, which takes over their scans. */
function joinEntries(foods) {
  const byId = new Map(foods.map(food => [food.id, food]));
  for (const food of foods) {
    const main = food.mainId === null || food.mainId === food.id ? null : byId.get(food.mainId);
    // A main entry that is missing, or knows less, does not hide this one.
    if (!main || main.mainId !== null || (main.nutrients[0] === null && food.nutrients[0] !== null)) food.mainId = null;
    else main.scans += food.scans;
  }
}

/**
 * Learns from the foods which words are brands. A word is a brand word when much of its use is in the brand field of
 * a brand with several products: "oreo" and "kraft" are, "banana" is not in spite of Banana Boat.
 */
export function learnBrands(foods) {
  const brands = new Map();
  const uses = new Map();
  const count = (map, key, by = 1) => map.set(key, (map.get(key) ?? 0) + by);
  for (const food of foods) {
    food.words = indexWords(food.name).slice(0, 30);
    food.brandWords = indexWords(food.brand).slice(0, 8);
    food.brandKey = food.brandWords.join(' ');
    if (food.mainId !== null) continue;
    if (food.brandKey) {
      const brand = brands.get(food.brandKey) ?? { foods: 0, scans: 0 };
      brand.foods++;
      brand.scans += food.scans;
      brands.set(food.brandKey, brand);
    }
    for (const word of new Set([...food.words, ...food.brandWords])) count(uses, word);
  }
  const established = key => brands.get(key)?.foods >= 5 || brands.get(key)?.scans >= 20;
  const own = new Map();
  for (const [key, { foods: size }] of brands) if (established(key)) for (const word of new Set(key.split(' '))) count(own, word, size);
  const words = new Set([...own].filter(([word, size]) => size >= 5 && size >= uses.get(word) * 0.35).map(([word]) => word));

  // Some brands are named after food: Sprouts, Chestnut Hill. A word is proper when many foods named so carry the
  // brand, and USDA, which writes plain words small, does not write it small or only by accident.
  const named = new Map();
  const ownNamed = new Map();
  const small = new Map();
  const capital = new Map();
  const insideName = new Set();
  for (const food of foods) {
    if (food.mainId !== null) continue;
    for (const word of new Set(food.words)) if (words.has(word)) {
      count(named, word);
      if (food.brandWords.includes(word)) count(ownNamed, word);
    }
    if (food.usda && !food.code) for (const words of food.name.match(/(?<![\p{L}'’])\p{Ll}[\p{L}'’]*(?: \p{Ll}[\p{L}'’]*)*/gu) ?? []) {
      const run = indexWords(words);
      run.forEach((word, i) => { count(small, word); count(small, `${run[i - 1]} ${word}`); });
    }
    if (food.usda && !food.code) for (const found of food.name.matchAll(/(?<![\p{L}'’])\p{Lu}[\p{L}'’]*/gu)) for (const word of indexWords(found[0])) {
      count(capital, word);
      if (found.index) insideName.add(word);
    }
  }
  const proper = new Set([...words].filter(word => {
    const own = (ownNamed.get(word) ?? 0) / (named.get(word) || 1);
    // A capital at the start of a name says nothing, so "Boar, wild" needs better proof than "Kudos Whole Grain Bar".
    return (small.get(word) ?? 0) * 10 <= (capital.get(word) ?? 0) && own >= (insideName.has(word) ? 0.3 : 0.5);
  }));

  // Oreo belongs to Nabisco as well: a company with a good part of the foods that name a brand is no stranger to it.
  const makers = new Map();
  for (const food of foods) {
    if (food.mainId !== null || !food.brandKey) continue;
    for (const word of new Set(food.words)) {
      if (!proper.has(word) || food.brandWords.includes(word)) continue;
      if (!makers.has(word)) makers.set(word, { all: 0, by: new Map() });
      makers.get(word).all++;
      count(makers.get(word).by, food.brandKey);
    }
  }
  const stranger = (word, food) => {
    if (!food.brandKey || !proper.has(word) || food.brandWords.includes(word)) return false;
    const { all, by } = makers.get(word);
    return by.get(food.brandKey) < Math.max(3, all / 10);
  };
  /** The brand words in a USDA name: "Hershey's", or "Oscar Mayer" in capitals. */
  const inName = name => {
    const capitals = [...name.matchAll(/(?<![\p{L}'’])\p{Lu}[\p{L}'’&-]*(?: \p{Lu}[\p{L}'’&-]*)*/gu)].map(([run]) => run.split(' ').flatMap(word => indexWords(word)));
    const found = new Set();
    for (const run of capitals) run.forEach((word, i) => {
      const pair = i ? `${run[i - 1]} ${word}` : '';
      if (proper.has(word)) found.add(word);
      else if (pair && established(pair) && !small.has(pair)) found.add(run[i - 1]).add(word);
    });
    return found;
  };
  return { words, spelled: own.keys(), established, stranger, inName };
}

function chooseTier(food, brands) {
  if (!food.name || food.mainId !== null) return BARCODE_ONLY;
  if (food.nutrients[0] === null) return INCOMPLETE;
  if (food.usda && !food.code && food.brandKey) return UNSCANNED;
  if (food.usda && !food.code) {
    // USDA also lists products, restaurant dishes and baby formula by brand; a plain word does not mean those.
    if (food.scans >= STAPLE_SCANS) return STAPLE;
    food.named = brands.inName(food.name);
    return food.named.size || /^[A-Z][a-z]?[A-Z' &.-]{4,}[,\s]/.test(food.name) || /^(?:infant formula|babyfood|baby food|toddler)/i.test(food.name) ? BRANDED_DISH : ORDINARY;
  }
  const tier = SCAN_TIERS.find(([least]) => food.scans >= least)?.[1] ?? UNSCANNED;
  return food.complete ? tier : tier >= UNSCANNED - 1 ? INCOMPLETE : tier + 1;
}

export function encodeNutrient(value, serving) {
  if (value === null) return 0;
  const hundredths = Math.round(value * 100);
  if (serving) {
    const size = serving / 100;
    for (const [unit, scale] of [[0, 1], [1, 10]]) {
      const stored = 1 + 3 * Math.round(value * size / 100 * scale) + unit;
      if (Math.abs(decodeNutrient(stored, size) - value) <= 0.0101 && stored < 3 * hundredths + 3) return stored;
    }
  }
  return 1 + 3 * hundredths + 2;
}

function encodeFoodBlock(foods) {
  const out = new Writer();
  out.varint(foods.length);
  for (const food of foods) {
    out.byte((food.usda ? FOOD_BIT.usda : 0) | (food.ml ? FOOD_BIT.ml : 0) | food.checked | (food.code ? FOOD_BIT.hasCode : 0) |
      (food.id === food.code ? FOOD_BIT.idIsCode : 0) | (food.measures.length ? FOOD_BIT.hasMeasures : 0));
  }
  for (const food of foods) out.byte(food.code ? CODE_LENGTHS.indexOf(food.code.length) : 0);
  let previous = 0;
  for (const food of foods) {
    if (!food.code) continue;
    out.varint((food.number - previous + CODE_CYCLE) % CODE_CYCLE);
    previous = food.number;
  }
  for (const food of foods) out.varint(food.serving);
  for (let i = 0; i < 6; i++) for (const food of foods) out.varint(encodeNutrient(food.nutrients[i], food.serving));
  out.text(foods.map(food => food.name).join('\n'));
  out.text(foods.map(food => food.brand).join('\n'));
  out.text(foods.map(food => food.label).join('\n'));
  out.text(foods.filter(food => food.id !== food.code).map(food => food.id).join('\n'));
  out.text(foods.filter(food => food.measures.length).map(food => food.measures.join('\t')).join('\n'));
  return out.done();
}

/** Text that many blocks repeat. Deflate finds the end of the dictionary most cheaply, so the commonest goes last. */
function buildDictionary(foods) {
  const counts = new Map();
  const add = (text, weight) => { if (text.length > 3) counts.set(text, (counts.get(text) ?? 0) + weight); };
  const step = Math.max(1, Math.floor(foods.length / 120_000));
  for (let i = 0; i < foods.length; i += step) {
    const { name, brand, label } = foods[i];
    add(`${brand}\n`, 0.3);
    add(`${label}\n`, 1);
    const words = name.split(' ');
    for (let j = 0; j < words.length; j++) {
      add(`${words[j]} `, 1);
      if (j + 1 < words.length) add(`${words[j]} ${words[j + 1]}${j + 2 < words.length ? ' ' : '\n'}`, 1);
    }
  }
  const useful = [...counts].filter(([, count]) => count >= 3).sort((a, b) => b[1] * (b[0].length - 2) - a[1] * (a[0].length - 2));
  const chosen = [];
  let size = 0;
  let joined = '';
  for (const [text] of useful) {
    if (joined.includes(text)) continue;
    const bytes = Buffer.byteLength(text);
    if (size + bytes > 32_000) break;
    chosen.push(text);
    joined += text;
    size += bytes;
  }
  return Buffer.from(chosen.reverse().join(''));
}

/** Word flags for every food, plus the paired and joined spellings that foods themselves use ("kit kat", "kitkat"). */
function indexFoods(foods, brands) {
  const wordIds = new Map();
  const postings = { word: [], food: [], flags: [] };
  const uses = new Map();
  const pairs = new Map();
  for (let i = 0; i < foods.length; i++) {
    if (foods[i].tier === BARCODE_ONLY) continue;
    for (const words of [foods[i].words, foods[i].brandWords]) {
      for (let j = 0; j < words.length; j++) {
        uses.set(words[j], (uses.get(words[j]) ?? 0) + 1);
        if (j + 1 < words.length && words[j].length > 1 && words[j + 1].length > 1) {
          const joined = words[j] + words[j + 1];
          const pair = pairs.get(joined);
          if (pair) pair.count++;
          else pairs.set(joined, { count: 1, words: [words[j], words[j + 1]] });
        }
      }
    }
  }
  for (const [joined, pair] of pairs) {
    const together = uses.get(joined) ?? 0;
    // Both spellings must be in real use: "pine apple" does not make a pineapple an apple.
    pair.join = together >= 3 && together * 20 >= pair.count;
    pair.split = pair.count >= 3 && pair.count * 4 >= together;
    if (pair.count < 3 || together < 3 || joined.length < 5 || /\d/.test(joined) || !(pair.join || pair.split)) pairs.delete(joined);
  }

  const seen = new Set();
  for (let i = 0; i < foods.length; i++) {
    const food = foods[i];
    if (food.tier === BARCODE_ONLY) continue;
    const { words: name, brandWords: brand } = food;
    const inBrand = new Set(brand.length ? brand : food.named);
    const key = `${name.join(' ')}|${brand.join(' ')}`;
    const { heading, qualifying } = nameParts(food, inBrand);
    const headWords = new Set(heading);
    const shape = seen.has(key) ? REPEAT_SHAPE : shapeOf(headWords.size, new Set(qualifying).size);
    seen.add(key);
    const established = brands.established(food.brandKey);
    const place = word => (brands.stranger(word, food) ? PLACE.qualifying
      : headWords.has(word) ? PLACE.heading
      : !inBrand.has(word) ? PLACE.qualifying
      : name.includes(word) ? (brand.length ? PLACE.named : PLACE.qualifying)
      : established && brands.words.has(word) ? PLACE.brand : PLACE.qualifying);
    const flags = new Map();
    const add = (word, at) => { if (!flags.has(word)) flags.set(word, shape | at); };
    for (const words of [name, brand]) for (const word of words) add(word, place(word));
    for (const words of [name, brand]) {
      for (let j = 0; j < words.length; j++) {
        const pair = pairs.get(words[j]);
        if (pair?.split) pair.words.forEach(word => add(word, place(words[j])));
        const joined = j + 1 < words.length ? words[j] + words[j + 1] : '';
        if (joined && pairs.get(joined)?.join) add(joined, place(words[j]));
      }
    }
    for (const [word, flag] of [[heading[0], FLAG.first], [heading.at(-1), FLAG.last]]) {
      if (word && !brands.stranger(word, food)) flags.set(word, flags.get(word) | flag);
    }
    for (const [word, flag] of flags) {
      let id = wordIds.get(word);
      if (id === undefined) wordIds.set(word, id = wordIds.size);
      postings.word.push(id);
      postings.food.push(i);
      postings.flags.push(flag);
    }
  }
  // Group by word; foods stay ascending because they were added in order.
  const words = [...wordIds.keys()];
  const starts = new Uint32Array(words.length + 1);
  for (const id of postings.word) starts[id + 1]++;
  for (let i = 0; i < words.length; i++) starts[i + 1] += starts[i];
  const next = starts.slice();
  const food = new Uint32Array(postings.word.length);
  const flags = new Uint8Array(postings.word.length);
  for (let i = 0; i < postings.word.length; i++) {
    const at = next[postings.word[i]]++;
    food[at] = postings.food[i];
    flags[at] = postings.flags[i];
  }
  return { words, starts, food, flags };
}

/** Blocks of words for the foods from `from` up to `to`. */
function encodeIndex(index, from, to, targetBytes) {
  const order = index.words.map((word, id) => [word, id]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const firstWords = [];
  const blocks = [];
  let block = null;
  const flush = () => {
    if (!block) return;
    const out = new Writer();
    out.varint(block.words.length);
    out.words(block.words);
    out.raw(block.sizes.done());
    out.raw(block.foods.done());
    out.raw(Buffer.from(block.flags));
    firstWords.push(block.words[0]);
    blocks.push(pack(out.done()));
    block = null;
  };
  for (const [word, id] of order) {
    const foods = [];
    for (let at = index.starts[id]; at < index.starts[id + 1]; at++) {
      if (index.food[at] >= from && index.food[at] < to) foods.push(at);
    }
    if (!foods.length) continue;
    // A very common word gets a block to itself, so a rare neighbour stays cheap to fetch.
    if (block && (block.size + foods.length * 2 > targetBytes)) flush();
    block ??= { words: [], sizes: new Writer(), foods: new Writer(), flags: [], size: 0 };
    const start = block.foods.length;
    let previous = from - 1;
    for (const at of foods) {
      block.foods.varint(index.food[at] - previous - 1);
      previous = index.food[at];
      block.flags.push(index.flags[at]);
    }
    block.words.push(word);
    block.sizes.varint(foods.length);
    block.sizes.varint(block.foods.length - start);
    block.size += foods.length * 2 + word.length;
  }
  flush();
  return { firstWords, blocks };
}

function encodeVocabulary(index, foods, brands) {
  const words = [];
  const trusted = new Set(brands.spelled);
  for (const food of foods) if (food.tier < PLAIN_TIERS) for (const word of food.words) trusted.add(word);
  const least = index.food.length > 1e6 ? 12 : 1;
  for (let id = 0; id < index.words.length; id++) {
    const count = index.starts[id + 1] - index.starts[id];
    if (index.words[id].length > 1 && !/\d/.test(index.words[id]) && (count >= least || trusted.has(index.words[id]))) words.push([index.words[id], count]);
  }
  words.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const out = new Writer();
  out.varint(words.length);
  out.words(words.map(([word]) => word));
  for (const [word, count] of words) out.byte(Math.round(Math.log2(count)) | (trusted.has(word) ? 128 : 0));
  return pack(out.done());
}

function encodeCodes(foods, tierStarts) {
  const coded = foods.map((food, i) => i).filter(i => foods[i].code)
    .sort((a, b) => foods[a].number - foods[b].number || a - b);
  const next = tierStarts.slice();
  const firsts = [];
  const blocks = [];
  for (let at = 0; at < coded.length; at += CODES_PER_BLOCK) {
    const part = coded.slice(at, at + CODES_PER_BLOCK);
    const out = new Writer();
    out.varint(part.length);
    out.numbers(next);
    let previous = 0;
    for (const i of part) {
      out.varint(foods[i].number - previous);
      previous = foods[i].number;
    }
    for (const i of part) {
      out.byte(foods[i].tier);
      if (next[foods[i].tier]++ !== i) throw new Error('Foods are out of order');
    }
    firsts.push(foods[part[0]].number);
    blocks.push(pack(out.done()));
  }
  const boot = new Writer();
  boot.varint(firsts.length);
  firsts.forEach((first, i) => boot.varint(first - (i ? firsts[i - 1] : 0)));
  boot.numbers(blocks.map(block => block.length));
  return { boot: pack(boot.done()), blocks };
}

/**
 * Returns the manifest and the files, by name. Options: `version`, `created`, `ext` (such as `.bin`, `.wasm` or
 * `.txt`), and `fileKb`, the target file size for each part of the pack.
 */
export async function buildPack(records, { version, created = new Date().toISOString(), ext = '.bin', fileKb = {}, log = () => {} } = {}) {
  const foods = [];
  for await (const record of records) {
    const food = prepareFood(record);
    if (food) foods.push(food);
  }
  joinEntries(foods);
  const brands = learnBrands(foods);
  for (const food of foods) food.tier = chooseTier(food, brands);
  foods.sort((a, b) => a.tier - b.tier || a.number - b.number || a.order - b.order || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  // Barcodes are read forward from the first food of a tier, so coded foods must come first in each.
  const tierStarts = TIERS.map((_, tier) => {
    const at = foods.findIndex(food => food.tier >= tier);
    return at < 0 ? foods.length : at;
  });
  const headFoods = tierStarts[TIERS.findIndex(tier => !tier.head)];
  log(`${foods.length} foods, ${headFoods} in the head`);

  const dictionary = buildDictionary(foods);
  const foodBlocks = (from, to) => {
    const blocks = [];
    for (let at = from; at < to; at += FOODS_PER_BLOCK) blocks.push(pack(encodeFoodBlock(foods.slice(at, Math.min(to, at + FOODS_PER_BLOCK))), dictionary));
    return blocks;
  };
  const parts = { headDocs: foodBlocks(0, headFoods), tailDocs: foodBlocks(headFoods, foods.length) };
  log('foods written');
  const index = indexFoods(foods, brands);
  log(`${index.words.length} words, ${index.food.length} postings`);
  const head = encodeIndex(index, 0, headFoods, 12_000);
  const tail = encodeIndex(index, headFoods, foods.length, 40_000);
  parts.headIndex = head.blocks;
  parts.tailIndex = tail.blocks;
  parts.vocabulary = [encodeVocabulary(index, foods, brands)];
  const codes = encodeCodes(foods, tierStarts);
  parts.codeBoot = [codes.boot];
  parts.codes = codes.blocks;
  const lengths = blocks => blocks.map(block => block.length);
  const tailBoot = new Writer();
  tailBoot.varint(tail.firstWords.length);
  tailBoot.words(tail.firstWords);
  tailBoot.numbers(lengths(tail.blocks));
  tailBoot.numbers(lengths(parts.tailDocs));
  parts.tailBoot = [pack(tailBoot.done())];

  const boot = prefixes => {
    const out = new Writer();
    out.varint(headFoods);
    out.varint(TIERS.length);
    TIERS.forEach((tier, i) => { out.varint(tierStarts[i]); out.varint(tier.bonus + 100); });
    out.varint(dictionary.length);
    out.raw(dictionary);
    out.varint(head.firstWords.length);
    out.words(head.firstWords);
    out.numbers(lengths(head.blocks));
    out.numbers(lengths(parts.headDocs));
    out.varint(prefixes.length);
    out.words(prefixes.map(([prefix]) => prefix));
    out.numbers(prefixes.map(([, block]) => block.length));
    return [pack(out.done())];
  };

  const assemble = () => {
    const files = [];
    const contents = new Map();
    const sections = {};
    for (const section of SECTIONS) {
      const target = (fileKb[section] ?? DEFAULT_FILE_BYTES[section] ?? Infinity) * 1024;
      const groups = [];
      let size = 0;
      for (const block of parts[section]) {
        if (!groups.length || size + block.length > target) {
          groups.push([]);
          size = 0;
        }
        groups.at(-1).push(block);
        size += block.length;
      }
      sections[section] = groups.map(group => {
        const bytes = Buffer.concat(group);
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        const file = { name: `${section}-${sha256.slice(0, 12)}${ext}`, bytes: bytes.length, sha256 };
        const twin = files.findIndex(other => other.sha256 === sha256);
        if (twin >= 0) return twin;
        contents.set(file.name, bytes);
        return files.push(file) - 1;
      });
    }
    const counts = { ordinary: tierStarts[PLAIN_TIERS], usda: 0, openfoodfacts: 0, withBarcode: 0, checkedLabel: 0, checkedSources: 0, incomplete: 0, barcodeOnly: 0 };
    for (const food of foods) {
      counts[food.usda ? 'usda' : 'openfoodfacts']++;
      if (food.code) counts.withBarcode++;
      if (food.checked) counts[food.checked === FOOD_BIT.checkedLabel ? 'checkedLabel' : 'checkedSources']++;
      if (!food.complete) counts.incomplete++;
      if (food.tier === BARCODE_ONLY) counts.barcodeOnly++;
    }
    const manifest = {
      format: PACK_FORMAT, version: '', created, foods: foods.length, bytes: files.reduce((sum, file) => sum + file.bytes, 0),
      counts, licence: LICENCE, sections, files,
    };
    manifest.version = version ?? createHash('sha256').update(files.map(file => file.sha256).join()).digest('hex').slice(0, 12);
    return { manifest, contents };
  };

  // Ranked lists for one and two letters come from the reader itself, run over the pack built so far.
  parts.prefixes = [];
  parts.boot = boot([]);
  const reader = memoryReader(assemble());
  // The same goes for three letters that begin so many words that ranking them on the phone would be slow.
  const starts = new Set();
  const uses = new Map();
  index.words.forEach((word, id) => {
    starts.add(word[0]);
    if (word.length > 1) starts.add(word.slice(0, 2));
    const start = word.slice(0, 3);
    const count = (uses.get(start) ?? 0) + index.starts[id + 1] - index.starts[id];
    uses.set(start, count);
    if (count > 10_000) starts.add(start);
  });
  const prefixes = [];
  for (const prefix of [...starts].sort()) {
    const ranked = await reader.rankPrefix(prefix);
    if (!ranked.length) continue;
    const out = new Writer();
    out.numbers(ranked);
    prefixes.push([prefix, pack(out.done())]);
  }
  parts.prefixes = prefixes.map(([, block]) => block);
  parts.boot = boot(prefixes);
  log('short prefixes ranked');
  return assemble();
}

export function memoryReader({ manifest, contents }) {
  return new PackReader(manifest, {
    local: true,
    read: async (file, start, end) => contents.get(manifest.files[file].name).subarray(start, end),
  });
}
