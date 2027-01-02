// Open Food Facts holds about 36,000 US restaurant items from one bulk import ("McDonald's, French
// Fries, Large", under random codes of up to 25 digits). Most state the numbers of a whole item
// against a made-up serving of 100 g. Most of those with a real weight were divided by it twice.
// The sizes of one item show which: a small and a large cola are the same per 100 ml.
import { verdict } from './nutrition.mjs';

const SIZE = /\b(extra small|extra large|small|medium|large|regular|kids?|kid's|child|mini|junior|senior|tall|grande|venti|trenta|short|\d+(\.\d+)? ?(fl )?oz|cup|bowl)\b/gi;
const split = (name) => /^([^,]{2,40}), (.+)$/.exec(name ?? '');
const spread = (list) => Math.max(...list) / Math.min(...list);
const group = (name, unit) => `${name.toLowerCase().replace(SIZE, '').replace(/[ ,]+/g, ' ').trim()}|${unit}`;

/** 'as stored' | 'scaled twice' | null for the sizes of one item, given as [kcal per 100, size]. */
export function howStored(sizes) {
  if (sizes.length < 2 || spread(sizes.map(([, size]) => size)) < 1.25) return null;
  const plain = spread(sizes.map(([kcal]) => kcal));
  const undone = spread(sizes.map(([kcal, size]) => kcal * size));
  if (undone <= 1.15 && plain >= 1.2) return 'scaled twice';
  if (plain <= 1.15 && undone >= 1.2) return 'as stored';
  return null;
}

const undo = (n, size) => Object.fromEntries(Object.entries(n).map(([k, v]) => [k, typeof v === 'number' ? (v * size) / 100 : v]));

export class Restaurants {
  #chains = new Map();
  #groups = new Map();

  /** row: { code, name, by }, size and unit of its serving. Call for every row first. */
  learn(row, size, unit) {
    const m = split(row.name);
    if (!m || row.by !== 'openfoodfacts-contributors' || row.code.replace(/^0+/, '').length <= 14) return;
    this.#chains.set(m[1], (this.#chains.get(m[1]) ?? 0) + 1);
    if (!(size > 0) || size === 100 || !(row.n.kcal > 0)) return;
    const key = group(row.name, unit);
    if (!this.#groups.has(key)) this.#groups.set(key, new Map());
    this.#groups.get(key).set(Math.round(size), [row.n.kcal, size]);
  }

  /** null when the row is not from that import, else { n, how }; n is null when it can't be settled. */
  settle(row, size, unit, valid) {
    const m = split(row.name);
    if (!m || row.by !== 'openfoodfacts-contributors' || !((this.#chains.get(m[1]) ?? 0) >= 20)) return null;
    if (valid && size !== 100) return null; // a real barcode with a real weight is an ordinary product
    const n = row.n;
    if (['kcal', 'carbs', 'protein', 'fat'].every((k) => n[k] === 0)) return { n, how: 'zero either way' };
    if (!(size > 0) || size === 100) return { n: null, how: 'per item, weight not known' };
    const other = undo(n, size);
    const how = howStored([...(this.#groups.get(group(row.name, unit))?.values() ?? [])]);
    if (how === 'as stored') return { n, how };
    if (how === 'scaled twice') return { n: other, how };
    // One size only: settled when just one of the two readings is possible at all.
    const [a, b] = [verdict(full(n)) === 'ok', verdict(full(other)) === 'ok'];
    if (a !== b) return a ? { n, how: 'as stored, the other reading is impossible' } : { n: other, how: 'scaled twice, the other reading is impossible' };
    return { n: null, how: 'one size only, cannot tell' };
  }
}

const full = (n) => ({ kcal: null, carbs: null, protein: null, fat: null, fibre: null, sugar: null, ...n });
