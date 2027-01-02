// Chooses one set of numbers for a barcode from everything known about it, and says why.
import { farFromAll, newerPhoto } from './label-choice.mjs';
import { agreesOnLabel } from './label-weight.mjs';
import { energyAgrees, energyRange, fillGap, kcalFromKj, looksNetCarbs, mendInconsistent, sameNumbers, verdict } from './nutrition.mjs';

const blank = { kcal: null, carbs: null, protein: null, fat: null, fibre: null, sugar: null };
export const full = (n) => ({ ...blank, ...n });

/**
 * How well the numbers turn back into what a US label can print: calories in steps of 5 or 10,
 * macros in whole grams (halves under 5 g). 1 = all do, 0 = none. Null when there is no serving.
 */
export function labelFit(n, size) {
  if (!size || size < 1 || size > 700) return null;
  const slack = 0.006 * size / 100;
  const per = (v) => (v * size) / 100;
  const near = (v, step) => Math.abs(v - Math.round(v / step) * step) <= 0.04 + slack + 0.004 * v;
  const kcal = per(n.kcal);
  const tests = [Math.abs(kcal - Math.round(kcal / (kcal > 52 ? 10 : 5)) * (kcal > 52 ? 10 : 5)) <= 0.6 + 0.006 * size];
  for (const k of ['carbs', 'protein', 'fat']) if (n[k] > 0) tests.push(near(per(n[k]), per(n[k]) < 5 ? 0.5 : 1));
  return tests.filter(Boolean).length / tests.length;
}

const isStep = (v, step) => Math.abs(v - Math.round(v / step) * step) < 1e-6;

/**
 * US labels print numbers per serving. When the "per 100 g" numbers are themselves label numbers
 * (110 kcal, 2 g, 7 g, 8 g) and stop being so once scaled to the serving, somebody typed the label
 * into the wrong column. Against USDA records of the same barcodes this reading is right 585 times
 * and wrong 17 for servings under 80 g, 135 to 30 for servings over 120 g with a poor fit.
 * Returns the numbers per 100 g, or null when there is no such sign.
 */
export function perServingMixUp(n, size) {
  if (!(size >= 2 && size <= 600) || Math.abs(size - 100) <= 20 || !(n.kcal >= 5)) return null;
  if (!isStep(n.kcal, n.kcal > 50 ? 10 : 5)) return null;
  if (!['carbs', 'protein', 'fat'].every((k) => isStep(n[k], n[k] < 5 ? 0.5 : 1))) return null;
  if (labelFit(n, size) >= (size < 100 ? 0.8 : 0.35)) return null;
  const fixed = Object.fromEntries(Object.entries(n).map(([k, v]) => [k, typeof v === 'number' ? (v * 100) / size : v]));
  return verdict(fixed) === 'ok' ? fixed : null;
}

/** True when `a` times 100/size is `b`: a holds per-serving numbers in the per 100 g column. */
function isPerServingOf(a, b, size) {
  if (!(size > 0) || Math.abs(size - 100) <= 15) return false;
  return ['kcal', 'carbs', 'protein', 'fat'].every((k) => Math.abs((a[k] * 100) / size - b[k]) <= Math.max(k === 'kcal' ? 10 : 2, 0.12 * b[k]));
}

const energyGap = (n) => { const [lo, hi] = energyRange(n); return Math.max(lo - n.kcal, n.kcal - hi, 0) / Math.max(n.kcal, 40); };

/**
 * Two complete, plausible records that differ. Tuned on 2,455 products whose label photo was read
 * and confirmed on 2,455 others: this order picks the right record 71% of the time (76% by scans);
 * always USDA 57%, always Open Food Facts 64%, newest date alone 65%; no rule could pass 93%.
 * `date` of the Open Food Facts side is that of its last photo, not of its last edit.
 */
export function betterRecord(off, usda) {
  const [a, b] = [off.n, usda.n];
  const net = looksNetCarbs(a);
  if (net !== looksNetCarbs(b)) return net ? ['usda', 'off has net carbs'] : ['off', 'usda has net carbs'];
  if (isPerServingOf(a, b, usda.size)) return ['usda', 'off is per serving'];
  const fit = (labelFit(a, off.size) ?? 1) - (labelFit(b, usda.size) ?? 1);
  if (Math.abs(fit) >= 0.2) return fit > 0 ? ['off', 'off fits label rounding'] : ['usda', 'usda fits label rounding'];
  const gap = energyGap(a) - energyGap(b);
  if (Math.abs(gap) >= 0.08) return gap < 0 ? ['off', 'off arithmetic closer'] : ['usda', 'usda arithmetic closer'];
  return (off.photo ?? 0) > (usda.when ?? 0) ? ['off', 'off photo newer'] : ['usda', 'usda newer'];
}

/** Same digits as USDA prints them: a copy, not a second opinion. */
export function looksCopied(off, usda) {
  const keys = ['kcal', 'carbs', 'protein', 'fat'];
  const used = keys.filter((k) => usda[k] > 0);
  if (!used.length) return true;
  const digits = (v) => { const s = String(v); const i = s.indexOf('.'); return i < 0 ? 0 : s.length - i - 1; };
  return used.every((k) => digits(off[k]) <= 2 && Math.abs(off[k] - usda[k]) <= Math.max(0.051, usda[k] * 0.006));
}

const YEAR = 365 * 86400;

/**
 * Entries dated over a year after the photo that was read, and saying something else.
 * A newer date alone does not beat a photo: in 335 such conflicts a third source backed one side,
 * the photo 315 times (some of those third sources may have been typed from the same photo). So a newer
 * entry wins only when a second, independent source has the same numbers. Newer photos: see newerPhoto.
 * Returns null, or { from, version, confirmed }.
 */
export function newerThanPhoto(label, off, usda) {
  if (!label?.taken) return null;
  const later = (when) => (when ?? 0) > label.taken + YEAR;
  const mine = off && verdict(full(off.n)) === 'ok' ? full(off.n) : null;
  const at = usda.findIndex((v) => verdict(full(v.n)) === 'ok');
  const theirs = at < 0 ? null : full(usda[at].n);
  const alike = (n) => sameNumbers(label.n, n) || agreesOnLabel(label.n, n, label.size ?? 100);
  if ((mine && alike(mine)) || (theirs && alike(theirs))) return null;
  const offLater = mine && later(off.edited);
  const usdaLater = theirs && later(usda[at].when);
  if (!offLater && !usdaLater) return null;
  if (mine && theirs && off.usdaMade === false && !looksCopied(mine, theirs) && sameNumbers(mine, theirs)) return { from: 'usda', version: at, confirmed: 'two sources' };
  return { from: offLater ? 'off' : 'usda', version: Math.max(at, 0), confirmed: null };
}

/**
 * off:   { n, size, us (US barcode), usdaMade: true | false | null (not known), photo (unix time of the last photo),
 *          edited (when the numbers were last edited), photoId and labelPhoto (number and time of the current nutrition photo),
 *          short (the barcode is a store's own 8-digit one), odd (calories unusual for the name) } or null
 * usda:  [{ n, size, when }] newest first
 * label: { n, size, by, sure, mark (earns "checked"), each (read per 100 g), loose (numbers per 100 by
 *          another source's serving size, used only to fill gaps), photo and taken (number and unix time of the photo),
 *          odd (calories unusual for the name), assumed (a number was not printed and taken as 0), disputed (another photo says something else), spare (from secondLook: for a product without other numbers) } or null
 * Returns { n, from: 'label'|'off'|'usda'|null, version, checked, why }.
 */
export function resolve({ off, usda = [], label = null }) {
  const at = usda.findIndex((v) => verdict(full(v.n)) === 'ok');
  const theirs = at < 0 ? null : full(usda[at].n);
  const raw = off ? full(off.n) : null;

  let aside = '';
  if (label?.sure && verdict(label.n) === 'ok') {
    // A reading per serving earns the mark in label-weight.mjs, one per 100 g only when a second source backs it.
    const backed = label.mark || (label.each && !label.assumed && energyAgrees(label.n, 10, 0.12) && ((raw && sameNumbers(label.n, raw)) || usda.some((v) => sameNumbers(label.n, full(v.n)))));
    const newer = newerThanPhoto(label, off, usda);
    if (newer?.confirmed) return { n: newer.from === 'usda' ? theirs : raw, from: newer.from, version: newer.version, checked: 'sources', why: `newer than the label photo, ${newer.confirmed}` };
    const photo = newerPhoto(label, off, usda.map((v) => full(v.n)));
    if (photo?.wins) return { n: raw, from: 'off', version: 0, checked: null, why: 'newer photo than the one read, entry prints as a label' };
    // Nothing else known is like the reading. Without USDA the entry is nearly always the one that is wrong
    // (by eye: reading right 33 of 43, entry 2). With a USDA record the photo is often of another product (17 of 40):
    // always under a store's short code (7 of 7), and in 14 of 23 whose weight could not be confirmed.
    const strange = farFromAll(label, [raw, ...usda.map((v) => full(v.n))]);
    // Popcorn filed under strawberries: where the calories are unusual for the name and the entry's are not, by eye
    // the entry was right 27 times, the reading 5, unclear 2.
    const misfiled = strange && raw && label.odd && !off.odd;
    if (misfiled || (strange && theirs && (off?.short || !backed))) aside = ', label photo may be of another product';
    else {
      const doubt = [backed ? '' : 'no mark', newer ? `newer ${newer.from} entry differs` : '', photo ? 'newer photo not read' : '', strange ? 'unlike every other record' : '', label.disputed ? 'photos differ' : ''].filter(Boolean);
      return { n: label.n, from: 'label', version: Math.max(at, 0), checked: doubt.length ? null : 'label', why: `label photo (${[label.by, ...doubt].join(', ')})` };
    }
  }
  if (aside) { const r = resolve({ off, usda }); return { ...r, why: r.why + aside }; }

  const state = raw ? verdict(raw) : null;
  let mine = state === 'ok' ? raw : null;
  let how = 'off only';
  if (state === 'missing') {
    const kj = kcalFromKj(raw);
    if (kj && verdict(kj) === 'ok') { mine = kj; how = 'off, calories from kJ'; }
  }
  let weak = null;
  if (state === 'inconsistent') {
    const mended = mendInconsistent(raw, off.size, (n) => (labelFit(n, off.size) ?? 0) >= 0.99);
    if (mended?.strong) { mine = mended.n; how = `off, ${mended.how}`; }
    else weak = mended;
  }
  if (state === 'ok' && off.us) {
    const fixed = perServingMixUp(raw, off.size);
    if (fixed) { mine = fixed; how = 'off, was per serving'; }
  }
  const pick = (from, why, checked = null) => (from === 'usda' ? { n: theirs, from, version: at, checked, why } : { n: mine, from, version: 0, checked, why });

  if (theirs && !mine) return pick('usda', `usda; off ${state ?? 'absent'}`);
  if (!theirs) {
    if (mine) return pick('off', how);
    if (label?.spare) return { n: full(label.spare.n), from: 'label', version: 0, checked: null, why: `label photo, no other numbers: ${label.spare.how}` };
    if (weak) return { n: weak.n, from: 'off', version: 0, checked: null, why: `off, ${weak.how}` };
    const filled = state === 'missing' ? fillGap(kcalFromKj(raw) ?? raw) : null;
    if (filled) return { n: full(filled), from: 'off', version: 0, checked: null, why: 'off, gap is zero by calories' };
    // A photo that shows only some numbers, or no weight, fills what is missing and earns no mark.
    const extra = label?.n ?? label?.loose;
    if (extra && state !== 'ok') {
      const blanks = { ...raw };
      for (const [k, v] of Object.entries(extra)) if (blanks[k] === null || blanks[k] === undefined) blanks[k] = v;
      if (verdict(blanks) === 'ok') return { n: full(blanks), from: 'off', version: 0, checked: null, why: 'gaps filled from the label photo' };
      if (verdict(full(extra)) === 'ok') return { n: full(extra), from: 'label', version: 0, checked: null, why: 'label photo, weight from another source' };
      if (state === 'missing' || !raw) return { n: full(blanks), from: raw ? 'off' : null, version: 0, checked: null, why: 'not repaired: missing' };
    }
    return { n: raw, from: raw ? 'off' : null, version: 0, checked: null, why: `not repaired: ${state ?? 'nothing known'}` };
  }

  // Both are complete and pass the arithmetic.
  const copied = off.usdaMade === true || usda.some((v) => looksCopied(mine, full(v.n)));
  if (sameNumbers(mine, theirs)) {
    if (copied) return pick('usda', 'same, one source');
    return off.usdaMade === false ? pick('usda', 'two sources agree', 'sources') : pick('usda', 'same, origin not known');
  }
  const [from, reason] = betterRecord({ n: mine, size: off.size, photo: off.photo }, { n: theirs, size: usda[at].size, when: usda[at].when });
  return pick(from, `differ; ${reason}`);
}
