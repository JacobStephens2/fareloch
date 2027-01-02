// The serving weight is the weakest part of a machine-read label: "47 g" is read as 470, "67 g" as 671,
// and one wrong digit spoils every number per 100 g. This compares it with all that is known about the product.
import { energyAgrees, isPureFat, printsTrue, trimToWeight, verdict } from './nutrition.mjs';

const MAIN = ['kcal', 'carbs', 'protein', 'fat'];
export const per100 = (serving, size) => Object.fromEntries(Object.entries(serving).map(([k, v]) => [k, v === null ? null : (v * 100) / size]));
const AGREES = 'numbers agree with a database';
const far = (a, b) => Math.max(a / b, b / a) > 1.25;
const near = (a, b) => Math.abs(a - b) <= Math.max(0.3, 0.05 * b);

/** True when one weight is the other with a digit added or dropped (47 and 470, 67 and 671, 2.5 and 25). */
export function digitSlip(a, b) {
  const [short, long] = [a, b].map((v) => String(Math.round(v * 10) / 10).replace('.', '')).sort((x, y) => x.length - y.length);
  if (long === short) return a !== b && far(a, b); // a lost decimal point
  if (long.length !== short.length + 1) return false;
  for (let i = 0; i < long.length; i++) if (long.slice(0, i) + long.slice(i + 1) === short) return true;
  return false;
}

/** Same product data, allowing for what one label rounds: "less than 1 g" is 0.5 to one person and 1 to the next. */
export function agreesOnLabel(a, b, size) {
  const step = 100 / Math.max(size, 5);
  return Math.abs(a.kcal - b.kcal) <= Math.max(6, 0.07 * b.kcal, 5.5 * step)
    && ['carbs', 'protein', 'fat'].every((k) => Math.abs(a[k] - b[k]) <= Math.max(1.2, 0.1 * b[k], 0.6 * step));
}

/** What household measures weigh, learned from USDA: "2 tbsp" is 10 to 45 g, never 300. */
export class HouseholdWeights {
  #units = new Map();
  static parse(text) {
    const m = /^\s*(?:about\s+)?(\d+(?:\.\d+)?)?(?:\s*(\d)\s*\/\s*(\d))?(?:\s*\/\s*(\d))?\s*(fl\.?\s*oz|[a-z]+)/i.exec(text ?? '');
    if (!m) return null;
    let count = m[1] ? Number(m[1]) : 0;
    if (m[4]) count /= Number(m[4]);
    if (m[2]) count += m[2] / m[3];
    const word = m[5].toLowerCase().replace(/[^a-z]/g, '').replace(/^tablespoons?$/, 'tbsp').replace(/^teaspoons?$/, 'tsp').replace(/^ounces?$/, 'oz').replace(/^onz$/, 'oz').replace(/(?<=..)s$/, '');
    return count > 0 && count <= 60 ? { count, word } : null;
  }

  learn(text, size) {
    const p = HouseholdWeights.parse(text);
    if (!p || !(size > 0)) return;
    const list = this.#units.get(p.word) ?? [];
    if (list.length < 20000) list.push(size / p.count);
    this.#units.set(p.word, list);
  }

  settle() { for (const [k, list] of this.#units) if (list.length < 50) this.#units.delete(k); else this.#units.set(k, Float64Array.from(list).sort()); }

  /** True: usual, false: far from what this measure weighs, null: not known. */
  usual(text, size) {
    const p = HouseholdWeights.parse(text);
    const list = p && this.#units.get(p.word);
    if (!list) return null;
    const at = (q) => list[Math.floor(q * (list.length - 1))];
    return size / p.count >= at(0.02) * 0.9 && size / p.count <= at(0.98) * 1.1;
  }
}

const MOST = { tsp: 32, tbsp: 75, cup: 1100 };
/**
 * "1 tbsp (138 g)": three to four times what the heaviest food weighs in that measure. By eye the weight was wrong in
 * 31 of 36 such photos, misread or misprinted. Below that it was right in 35 of 40, and the measure was misread ("tsp" for "Tbsp").
 */
export function tooHeavy(text, size) {
  const p = HouseholdWeights.parse(text);
  return Boolean(p && MOST[p.word] && size / p.count >= MOST[p.word]);
}

const digitsOf = (v) => String(Math.round(v));
/** 30 and 33, 28 and 38: same length, one digit apart. */
const oneDigitOff = (a, b) => digitsOf(a).length === digitsOf(b).length && [...digitsOf(a)].filter((d, i) => d !== digitsOf(b)[i]).length === 1;
const energyMiss = (v) => Math.abs(4 * v.carbs + 4 * v.protein + 9 * v.fat - v.kcal);

/** How a database record compares with what was read, both for the serving that was read. */
function compare(serving, size, n) {
  const theirs = Object.fromEntries(MAIN.map((k) => [k, (n[k] * size) / 100]));
  const off = MAIN.filter((k) => Math.abs(serving[k] - theirs[k]) > Math.max(k === 'kcal' ? 5.5 : 0.6, 0.07 * Math.max(serving[k], theirs[k])));
  // The same numbers for another weight: every one is out by the same factor.
  const ratios = MAIN.filter((k) => serving[k] >= 3 && theirs[k] > 0).map((k) => serving[k] / theirs[k]).sort((a, b) => a - b);
  const factor = off.length >= 2 && ratios.length >= 2 && ratios.at(-1) / ratios[0] < 1.15 ? ratios[ratios.length >> 1] : null;
  return { theirs, off, implied: factor ? size * factor : null };
}

/**
 * label: { serving, size, text, claude (read by eye), sweetened, flags (from explainedBy), assumed (a number was not printed
 * and taken as 0), packWeight (the weight is the net contents of a one-serving pack) }, sources: [{ n (per 100) or null, size or null }],
 * households: HouseholdWeights, odd: (n) => true when the calories are unusual for a product of this name.
 * Returns { size, n, kind, use, mark }: the weight to go by, the numbers per 100, how it was judged,
 * whether the reading may replace other numbers, and whether it earns the mark "checked against the label".
 * The kinds were set by reading 126 photos by eye and comparing.
 */
export function judgeLabel(label, sources, households, odd = () => false) {
  const { serving, size } = label;
  const n = per100(serving, size);
  const check = (m) => verdict({ fibre: null, sugar: null, ...m, ...(label.sweetened ? { sweetened: true } : {}), ...label.flags });
  const state = check(n);
  const known = sources.filter((s) => s.n && verdict({ fibre: null, sugar: null, ...s.n }) === 'ok');
  const sizes = [...new Set(sources.map((s) => s.size).filter((v) => v > 0))];
  const whole = MAIN.every((k) => typeof serving[k] === 'number');
  const out = (kind, use, mark, w = size) => {
    const m = w === size ? n : per100(serving, w);
    const sums = !(Math.max(serving.sugar ?? 0, serving.fibre ?? 0) > serving.carbs + 1);
    const adds = energyAgrees(m, 10, 0.12);
    const sound = check(m) === 'ok' && (adds || label.claude || label.sweetened || kind === AGREES);
    return { size: w, n: m, kind, use: use && sound, mark: use && mark && sums && adds && sound && !label.assumed && (!label.packWeight || kind === AGREES) };
  };
  if (!whole) return out('some numbers not read', false, false);
  if (tooHeavy(label.text, size)) {
    if (sizes.some((w) => near(size, w))) return out('weight too much for the measure, but another source has it', true, false);
    const lighter = sizes.find((w) => !tooHeavy(label.text, w) && check(per100(serving, w)) === 'ok');
    return lighter ? out('weight too much for the measure, database weight used', true, false, lighter) : out('weight too much for the measure', false, false);
  }
  if (state === 'ok' && known.some((s) => agreesOnLabel(n, s.n, size))) return out(AGREES, true, true);
  // Four zeros are more often a failed reading than a diet drink, unless something else says so too.
  if (MAIN.every((k) => serving[k] === 0) && !label.claude && size > 15) return out('all zeros', false, false);

  const same = sizes.some((w) => near(size, w));
  const usual = households.usual(label.text, size);
  const views = known.map((s) => compare(serving, size, s.n));
  const other = sizes.find((w) => !near(size, w) && known.some((s) => agreesOnLabel(per100(serving, w), s.n, w)));
  const slip = !same && sizes.some((w) => digitSlip(size, w));
  if (other && ((!same && digitSlip(size, other)) || (state !== 'ok' && far(size, other)))) return out('weight misread, database weight fits', true, true, other);
  const implied = !same && usual !== true ? views.flatMap((v) => (v.implied ? [Math.round(v.implied), Math.floor(v.implied), Math.ceil(v.implied)] : [])).find((w) => w > 0 && digitSlip(size, w)) : null;
  if (implied) return out('weight misread, database numbers fit another', true, true, implied);
  if (state === 'impossible') return out('impossible at this weight', false, false);
  if (label.claude) return out('read by eye', true, !slip);
  if (slip) return out('weight has a digit too many or too few', false, false);
  // Three numbers as in the database and one that spoils the calories: a misread digit.
  if (views.some((v) => v.off.length === 1 && energyMiss(serving) - energyMiss(v.theirs) >= 5)) return out('one number probably misread', false, false);
  // 62 read as 82, 330 as 130: the database weight is the better guess, but only a guess.
  if (other) return out('two weights possible', true, false, !same && oneDigitOff(size, other) && far(size, other) ? other : size);
  if (!same && views.some((v) => v.implied && oneDigitOff(size, v.implied))) return out('two weights possible', true, false);
  if (same) return known.length ? out('weight known, numbers differ', true, true) : out('weight known, no numbers to compare', true, true);
  if (sizes.length) return out('weight and numbers differ', true, false);
  if (usual === false) return out('unusual weight for the measure', false, false);
  if (odd(n)) return out('unusual calories for the name', true, false);
  if (known.length) return out('no weight to compare, numbers differ', true, false);
  return out(`nothing to compare${usual ? ', usual measure' : ''}`, true, true);
}

/**
 * A reading judgeLabel would not use, looked at again for a product that has no other numbers. Checked by eye
 * on 40 photos each: the entry has the same numbers though they do not add up, right 39 times; the label is
 * true within its own rounding, 38, or 37 where the weight is unusual for the measure; macros that weigh a
 * little more than the serving, 30 of 32; four zeros, 40. All others were right 32 times in 40 and stay out.
 * label: { serving, size, text }, sources as in judgeLabel. Returns { n, size, how } or null; never earns the mark.
 */
export function secondLook({ serving, size, text }, sources) {
  if (!serving || !MAIN.every((k) => typeof serving[k] === 'number')) return null;
  if (MAIN.every((k) => serving[k] === 0)) {
    if (sources.some((s) => s.n && MAIN.some((k) => s.n[k] > 0))) return null;
    // Nothing of everything needs no weight.
    if (!(size > 0) || tooHeavy(text, size)) return serving.fibre > 0 || serving.sugar > 0 ? null : { n: { ...serving }, size: null, how: 'all zeros' };
    // The weight had a digit too many 3 times in 40, each time set right by the entry.
    return { n: per100(serving, size), size: sources.map((s) => s.size).find((w) => w > 0 && digitSlip(size, w)) ?? size, how: 'all zeros' };
  }
  if (!(size > 0) || tooHeavy(text, size)) return null;
  const n = per100(serving, size);
  if (n.kcal > 902 && !isPureFat(n)) return null;
  const same = sources.some((s) => s.n && MAIN.every((k) => typeof s.n[k] === 'number') && agreesOnLabel(n, s.n, size));
  const prints = printsTrue(serving, size);
  if (!prints && !(same && n.carbs + n.protein + n.fat <= 115)) return null;
  return { n: { ...trimToWeight(n), rounded: true }, size, how: same ? 'same as the entry' : 'true within label rounding' };
}
