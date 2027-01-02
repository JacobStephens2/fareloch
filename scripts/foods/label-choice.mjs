// Which photo of a product to go by, when several were read or a newer one exists.
import { agreesOnLabel, per100 } from './label-weight.mjs';
import { energyAgrees, verdict } from './nutrition.mjs';

const MAIN = ['kcal', 'carbs', 'protein', 'fat'];
const DAY = 86400;
const whole = (n) => Boolean(n) && MAIN.every((k) => typeof n[k] === 'number');
/** Numbers per 100 of one reading, or null when one of the four or the weight is missing. */
const numbers = (r) => { const n = r.each ?? (r.size > 0 && r.serving ? per100(r.serving, r.size) : null); return whole(n) ? n : null; };
const worth = (r) => (whole(r.each ?? r.serving) ? 8 : 0) + (r.size || r.each ? 4 : 0) + (r.claude ? 2 : 0);

/** The sample label the FDA prints in its guides (8 servings of 2/3 cup, 55 g, 230 calories): people upload it as a product's own. */
export function isSampleLabel(serving, size) {
  return size === 55 && serving?.kcal === 230 && serving.carbs === 37 && serving.protein === 3 && serving.fat === 8
    && [null, undefined, 4].includes(serving.fibre) && [null, undefined, 12].includes(serving.sugar);
}

/**
 * A Supplement Facts panel that lists no calories or macros at all means four zeros: what would round to 0 may be left out.
 * By eye true for 40 of 40 (capsules, tablets, drops). Not believed for things that plainly feed: there the panel is part of a label.
 */
export const mayListNothing = (name) => !/\b(protein|whey|casein|shakes?|gainer|meal|gumm(y|ies)|chews?|bars?|cookies?|chocolate|candy|honey|syrup)\b/i.test(name ?? '');

/**
 * readings: [{ serving, each, size, claude, photo, taken (unix time, 0 = not known) }], records: [numbers per 100] of databases.
 * One reading per photo first (by eye before by machine, the later file on a tie), then between photos:
 * the newest one that is complete. Only a much older photo loses on age alone: within half a year two
 * photos that differ mean a misread digit or another product, and the one somebody else confirms is taken.
 * Returns a copy of that reading; `disputed` when another photo says something else and nothing confirms
 * the chosen one, `confirmed` when a second photo says the same.
 */
export function chooseReading(readings, records = []) {
  const photos = new Map();
  readings.forEach((r, i) => {
    const key = r.photo === null || r.photo === undefined ? `?${i}` : String(r.photo);
    const old = photos.get(key);
    if (!old || worth(r) >= worth(old)) photos.set(key, r);
  });
  const all = [...photos.values()];
  const good = all.filter(numbers).sort((a, b) => (b.taken || 0) - (a.taken || 0) || worth(b) - worth(a));
  if (!good.length) return { ...all.reduce((a, b) => (worth(b) >= worth(a) ? b : a)) };
  const same = (a, b, size) => agreesOnLabel(a, b, size ?? 100) || agreesOnLabel(b, a, size ?? 100);
  const agreeing = (r) => good.filter((o) => o !== r && same(numbers(r), numbers(o), r.size)).length;
  const backed = (r) => agreeing(r) > 0 || records.some((n) => whole(n) && same(numbers(r), n, r.size));
  let pick = good[0];
  if (!backed(pick)) {
    const other = good.find((r) => r !== pick && backed(r) && !(pick.taken && r.taken && pick.taken - r.taken > 180 * DAY));
    if (other) pick = other;
  }
  const against = good.length - 1 - agreeing(pick);
  return { ...pick, confirmed: agreeing(pick) > 0, disputed: against > 0 && !(pick === good[0] && backed(pick)) };
}

/** True when the numbers turn back into whole label numbers (halves for the small ones) at this serving. */
const prints = (n, size) => MAIN.every((k) => { const v = (n[k] * size) / 100; return Math.abs(v - Math.round(v * 2) / 2) <= 0.02 + 0.006 * v; });

/**
 * A nutrition photo newer than the one that was read. label: { n, size, photo, taken }, off: { n, size, photoId, labelPhoto, edited },
 * usda: numbers per 100 of the USDA records.
 * Looked up by eye for 118 products whose entry and older reading differ: the reading was still right in 61,
 * the entry in 49, so such a reading earns no mark. The entry wins only when its photo is over half a year
 * newer, its numbers print as a label at its own serving and two or more of them differ: right 23 times and
 * wrong 2 when no later edit than that photo is known; with a later edit 8 to 3, or even where USDA has the
 * numbers that were read, so then the reading stays. Returns null (nothing newer, or the same numbers) or { wins }.
 */
export function newerPhoto(label, off, usda = []) {
  if (!label?.taken || !off?.labelPhoto || String(off.photoId ?? '') === String(label.photo ?? '')) return null;
  const days = (off.labelPhoto - label.taken) / DAY;
  if (!(days > 1)) return null;
  const n = { fibre: null, sugar: null, ...off.n };
  // Nothing to compare with: about one label in twenty has changed when a later photo exists.
  if (verdict(n) !== 'ok') return days > 30 ? { wins: false } : null;
  if (agreesOnLabel(label.n, n, label.size ?? 100)) return null;
  const size = off.size;
  const differ = size ? MAIN.filter((k) => Math.abs(n[k] - label.n[k]) * size / 100 > (k === 'kcal' ? 9 : 0.9)).length : 0;
  const untouched = !off.edited || off.edited - off.labelPhoto < 2 * DAY;
  const alone = !usda.some((v) => whole(v) && agreesOnLabel(label.n, v, label.size ?? 100));
  return { wins: days > 180 && (untouched || alone) && differ >= 2 && Math.abs(size - 100) > 1 && prints(n, size) && energyAgrees(n, 10, 0.12) };
}

/**
 * True when every complete record is far from the reading in three or all four numbers and no common factor
 * (serving size, per-serving mix-up, prepared or dry) explains it: the photo may show another product.
 */
export function farFromAll(label, records) {
  const step = 100 / Math.max(label.size ?? 100, 5);
  const known = records.filter((n) => n && verdict({ fibre: null, sugar: null, ...n }) === 'ok');
  if (!known.length) return false;
  return known.every((n) => {
    const far = MAIN.filter((k) => Math.abs(label.n[k] - n[k]) > Math.max(k === 'kcal' ? 25 : 3, 0.25 * Math.max(label.n[k], n[k]), (k === 'kcal' ? 6 : 0.75) * step));
    if (far.length < 3) return false;
    const ratios = MAIN.filter((k) => label.n[k] >= 1 && n[k] >= 1 && (label.n[k] >= 3 || n[k] >= 3)).map((k) => label.n[k] / n[k]).sort((a, b) => a - b);
    return !(ratios.length >= 2 && ratios.at(-1) / ratios[0] < 1.3);
  });
}
