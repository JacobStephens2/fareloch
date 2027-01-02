// Pure rules about nutrition numbers. Everything is per 100 g (or 100 ml) unless a name says "serving".
// A number that is not known is null, never 0.

export const FIELDS = ['kcal', 'carbs', 'protein', 'fat', 'fibre', 'sugar'];

/** Finite number or null. Accepts strings; empty, missing and non-numeric become null, never 0. */
export function num(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function round(value, digits) {
  if (value === null || value === undefined) return null;
  const f = 10 ** digits;
  const r = Math.round(value * f) / f;
  return r === 0 ? 0 : r;
}

/** Calories expected from the macros. Fibre and polyols may count for anything from 0 to 4 kcal/g. */
export function energyRange({ carbs, protein, fat, fibre = 0, polyols = 0, alcohol = 0 }) {
  const hi = 4 * carbs + 4 * protein + 9 * fat + 7 * 0.789 * (alcohol ?? 0);
  const lo = hi - 4 * Math.min(fibre ?? 0, carbs) - 4 * Math.min(polyols ?? 0, carbs);
  return [lo, hi];
}

/** True when kcal is within `abs` kcal or `rel` of what the macros allow. */
export function energyAgrees(n, abs = 25, rel = 0.2) {
  const [lo, hi] = energyRange(n);
  const d = Math.max(lo - n.kcal, n.kcal - hi, 0);
  return d <= abs || d <= rel * Math.max(n.kcal, hi);
}

/**
 * True when a printed label can be true as it stands: somewhere within its rounding (5 or 10 kcal, 1 g, half a
 * gram of fat under 5 g) the calories follow from the macros and the macros weigh no more than the serving.
 * 130 kcal and 14 g of fat in 14 g of oil is 929 kcal per 100 g, and still right.
 * `serving` holds the numbers as printed, for `size` g or ml.
 */
export function printsTrue({ kcal, carbs, protein, fat, fibre }, size) {
  if ([kcal, carbs, protein, fat].some((v) => typeof v !== 'number' || v < 0) || !(size > 0)) return false;
  const half = { kcal: kcal > 50 ? 5 : 2.5, fat: fat < 5 ? 0.25 : 0.5 };
  const least = Math.max(0, carbs - 0.5) + Math.max(0, protein - 0.5) + Math.max(0, fat - half.fat);
  if (least > 1.02 * size + (size < 10 ? 0.05 : 0.5)) return false;
  const lo = 4 * Math.max(0, carbs - (fibre ?? 0) - 0.5) + 4 * Math.max(0, protein - 0.5) + 9 * Math.max(0, fat - half.fat);
  const hi = 4 * (carbs + 0.5) + 4 * (protein + 0.5) + 9 * (fat + half.fat);
  const gap = Math.max(lo - (kcal + half.kcal), kcal - half.kcal - hi, 0);
  return gap <= 0.05 * kcal;
}

/** Nearly all fat: oils, ghee, lard. */
export const isPureFat = (n) => n.fat >= 90 && n.fat <= 108 && (n.carbs ?? 0) + (n.protein ?? 0) <= 3;

/**
 * 120 kcal and 13 g of fat in 13 g of oil is a true label and 923 kcal per 100 g, which no food has.
 * Such rounding is taken off: at most 900 kcal and 100 g. Against label photos right 272 times in 276.
 * Anything else comes back as it is.
 */
export function trimPureFat(n) {
  if (verdict(n) !== 'impossible' || !isPureFat(n) || (n.carbs ?? 0) < 0 || (n.protein ?? 0) < 0 || n.kcal < 750 || n.kcal > 1010) return n;
  return { ...n, kcal: Math.min(900, n.kcal), fat: Math.min(100, n.fat) };
}

/** 2 g of protein in 1.8 g of gelatin: macros that weigh more than the food are scaled down to its weight. */
export function trimToWeight(n) {
  const grams = n.carbs + n.protein + n.fat;
  const f = grams > 105 || Math.max(n.carbs, n.protein, n.fat) > 100.5 ? 100 / grams : 1;
  const less = (v) => (typeof v === 'number' ? v * f : v);
  return { ...n, kcal: Math.min(900, n.kcal), carbs: less(n.carbs), protein: less(n.protein), fat: less(n.fat), fibre: less(n.fibre), sugar: less(n.sugar) };
}

/**
 * What a reader saw on the label that explains calories the macros do not add up to, as flags for `verdict`.
 * n: numbers per 100; why: 'sugar alcohol', 'allulose', 'alcohol', 'acid' or 'EU fibre' (2 kcal a gram, not in the carbs).
 */
export function explainedBy(n, why) {
  if (why === 'sugar alcohol' || why === 'allulose') return { sweetened: true, rounded: true };
  if (why === 'acid' || why === 'EU fibre') return { rounded: true };
  const gap = n.kcal - 4 * n.carbs - 4 * n.protein - 9 * n.fat;
  return why === 'alcohol' ? { rounded: true, ...(gap > 0 ? { alcohol: round(gap / 5.523, 1) } : {}) } : {};
}

/**
 * One word for the state of a per-100 set of numbers.
 *  'missing'      calories or a main macro is not known
 *  'impossible'   negative, over 100 g of one macro, macros over 105 g in all, over 902 kcal
 *  'inconsistent' calories do not follow from the macros
 *  'ok'
 * `n.rounded` is set by mendInconsistent. `n.sweetened` (see mayHoldSugarAlcohols) allows calories below the macros, down to what sugar,
 * protein and fat hold for certain.
 */
export function verdict(n) {
  const main = [n.kcal, n.carbs, n.protein, n.fat];
  if (main.some((v) => v === null || v === undefined)) return 'missing';
  if (main.some((v) => v < 0) || (n.fibre ?? 0) < 0 || (n.sugar ?? 0) < 0) return 'impossible';
  if (n.carbs > 100.5 || n.protein > 100.5 || n.fat > 100.5) return 'impossible';
  if (n.carbs + n.protein + n.fat > 105 || n.kcal > 902) return 'impossible';
  if (energyAgrees(n) || n.rounded) return 'ok';
  return n.sweetened && n.kcal < energyRange(n)[0] && n.kcal >= 0.8 * (4 * (n.sugar ?? 0) + 4 * n.protein + 9 * n.fat) ? 'ok' : 'inconsistent';
}

/**
 * Labels need not state sugar alcohols, which hold half the energy of other carbs or none. They
 * explain low calories in foods named for them and in ones that are all carbs with no sugar, such
 * as gum. As in server/src/nutrition.ts, with one more condition for the nameless kind: more than 0
 * but under 1.5 kcal per gram of carbs is calories per serving beside carbs per 100 g (against USDA
 * and label photos right 3 times, wrong 119 times; outside that band right about 9 times in 10).
 */
export function mayHoldSugarAlcohols(n, name) {
  const words = (name ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f'\u2019]/g, '').replace(/-/g, ' ');
  return /\b(gums?|sugar ?free|sugarless|no sugar added|zero sugar|keto)\b/.test(words) ||
    (typeof n.sugar === 'number' && n.sugar <= 1 && (n.carbs ?? 0) >= 50 && (n.protein ?? 0) <= 2 && (n.fat ?? 0) <= 2 &&
      !(n.kcal > 5 && n.kcal < 1.5 * n.carbs));
}

const MACROS = ['carbs', 'protein', 'fat'];
const within = (a, b, rel, abs) => Math.abs(a - b) <= Math.max(abs, rel * Math.max(Math.abs(a), Math.abs(b)));
/** True when both sets say the same thing: calories within 7% (or 6 kcal), macros within 10% (or 1.2 g). */
export function sameNumbers(a, b) {
  if (verdict(a) === 'missing' || verdict(b) === 'missing') return false;
  return within(a.kcal, b.kcal, 0.07, 6) && MACROS.every((k) => within(a[k], b[k], 0.1, 1.2));
}

/**
 * Calories from the record's own kJ figure, when calories are missing. Returns numbers or null.
 *
 * Other tempting repairs were measured against 16,751 label photos and rejected: recomputing
 * calories from the macros when the two disagree is right 54% of the time, undoing a presumed
 * serving/100 g mix-up 57%, taking the kJ figure over the kcal one 33-68%.
 */
export function kcalFromKj(n) {
  if (typeof n.kcal === 'number' || !(n.kj > 0)) return null;
  const fixed = { ...n, kcal: n.kj / 4.184 };
  return verdict(fixed) === 'inconsistent' || verdict(fixed) === 'impossible' ? null : fixed;
}

/**
 * Fills a gap the calories leave no room for. US labels may leave out a macro that is zero; when
 * the other numbers already account for all the calories, the missing ones are zero. Against label
 * photos this is right 89% of the time for carbs and 92% for fat; for protein alone 73%, so that
 * case is left unknown. Returns numbers or null.
 */
export function fillGap(n) {
  const missing = ['kcal', ...MACROS].filter((k) => typeof n[k] !== 'number');
  if (missing.length === 0 || typeof n.kcal !== 'number') return null;
  if (missing.length === 1 && missing[0] === 'protein') return null;
  if (missing.length === 3) return null; // calories alone say nothing (right 6 times in 13)
  const known = 4 * (n.carbs ?? n.sugar ?? 0) + 4 * (n.protein ?? 0) + 9 * (n.fat ?? n.sat ?? 0) + 5.523 * (n.alcohol ?? 0);
  if (Math.abs(n.kcal - known) > Math.max(3, 0.04 * n.kcal)) return null;
  const fixed = { ...n };
  for (const k of missing) fixed[k] = k === 'carbs' ? (n.sugar ?? 0) : k === 'fat' ? (n.sat ?? 0) : 0;
  return verdict(fixed) === 'ok' ? fixed : null;
}

const timesMacros = (n, f) => Object.fromEntries(Object.entries(n).map(([k, v]) => [k, typeof v === 'number' && k !== 'kcal' && k !== 'kj' ? v * f : v]));
const closeTo = (n, abs, rel) => { const [lo, hi] = energyRange(n); return Math.max(lo - n.kcal, n.kcal - hi, 0) <= Math.max(abs, rel * n.kcal); };

/**
 * Repairs or accepts numbers whose calories do not follow from the macros, only in the ways that
 * label photos bear out. `fits(n)` tells whether numbers turn back into printable label numbers.
 * Returns { n, how, strong } or null. `strong` ones may compete with another source.
 */
export function mendInconsistent(n, size, fits) {
  if (verdict(n) !== 'inconsistent') return null;
  // Calories per 100 g beside macros per serving. Right 284 times in 302.
  if (size > 0 && Math.abs(size - 100) > 15) {
    const fixed = timesMacros(n, 100 / size);
    if (verdict(fixed) === 'ok' && closeTo(fixed, 12, 0.06) && fits(fixed)) return { n: fixed, how: 'macros were per serving', strong: true };
  }
  // A slipped decimal point in the calories. Right 224 times in 268.
  const ten = { ...n, kcal: n.kcal * 10 };
  if (n.kcal > 0 && verdict(ten) === 'ok' && closeTo(ten, 6, 0.03)) return { n: ten, how: 'calories were a tenth' };
  if (n.kcal === 0) return null;
  const [lo, hi] = energyRange(n);
  // Rounding on the label of a small serving: the numbers print as a label there and the gap is under 7 kcal.
  // Right 311 times in 349; wider gaps 49 in 75, numbers that do not print 58 in 117, and calories up to
  // 30% too high for a larger serving 46 of 188 scans, so those are left unknown.
  if (size > 0 && size <= 15 && fits(n) && (Math.max(lo - n.kcal, n.kcal - hi) * size) / 100 < 7) return { n: { ...n, rounded: true }, how: 'gap is label rounding' };
  return null;
}

/** Total carbohydrate holds fibre and sugar, so less than both together is net carbs or a typing error. */
export const looksNetCarbs = (n) => typeof n.fibre === 'number' && typeof n.sugar === 'number' && typeof n.carbs === 'number' && n.carbs + 1.5 < n.fibre + n.sugar;

const CAN_BE_ZERO = /water|agua|\beau\b|aqua|seltzer|sparkling|soda|cola|coke|pepsi|sprite|fanta|diet|zero|sugar.?free|unsweet|\btea|\bthe\b|\bth[ée]\b|coffee|caf[eé]|espresso|cold brew|sweetener|stevia|sucralose|monk ?fruit|erythritol|splenda|\bsalt|\bsal\b|season|sazon|spice|pepper|herb|oregano|basil|thyme|cumin|cinnamon|paprika|turmeric|chil[ie]|garlic|onion powder|dill|parsley|bay lea|nutmeg|clove|ginger|vinegar|mustard|hot sauce|sauce piquante|extract|drops|spray|electrolyt|energy|hydrat|gum\b|vitamin|supplement|creatine|workout|amino|bcaa|collagen|pickle|bouillon|broth|\brub\b|baking (soda|powder)|cream of tartar|gelatin|jell|konjac|shirataki|\bice\b|croix|bubly|gatorade|powerade|lemonade|limeade|drink|beverage|lemon juice|lime juice|root beer|capsule|tablet|worcestershire|soy sauce|syrup|kombucha|probiotic|psyllium|melatonin|food colou?r|liquid smoke|mints?\b/i;

/**
 * Four zeros are a real label for water, spices and diet drinks. For other foods they mean that
 * somebody left the form blank, unless the serving is too small to count.
 */
export function zerosAreReal(name, categories, servingSize) {
  if (servingSize > 0 && servingSize <= 15) return true;
  return CAN_BE_ZERO.test(`${name ?? ''} | ${categories ?? ''}`);
}

const ALCOHOLIC = /\b(beers?|bi[eè]res?|cerveza|birra|wines?|vins?|vino|ales?|lagers?|ipa|stouts?|porter|pilsner|pilsener|champagne|prosecco|cava|sauvignon|chardonnay|merlot|pinot|riesling|cabernet|vodka|whisk(e)?y|bourbon|rum|gin|tequila|mezcal|brandy|cognac|liqueurs?|spirits?|sake|soju|hard (seltzer|cider|lemonade|tea|kombucha)|alcoholic beverages?|cocktails?|margarita|sangria|vermouth|(vanilla|almond|lemon|orange|peppermint|mint|rum) extract)\b/i;
const SOFT = /non.?alcoholic|alcohol.?free|root beer|ginger (ale|beer)|0[.,]0 ?%|vinegar|sauce|mustard|cheese|batter|bratwurst|chips|cake|candy|jelly|jerky|virgin|mix(er)?\b|cooking|raisin/i;

/**
 * Labels of drinks rarely state alcohol in grams, so their calories look too high for the macros.
 * For drinks that are plainly alcoholic the gap is the alcohol: returns it in % vol, or null.
 */
export function impliedAlcohol(n, name, categories) {
  const text = `${name ?? ''} | ${categories ?? ''}`;
  if (n.alcohol > 0 || !ALCOHOLIC.test(text) || SOFT.test(text)) return null;
  if ([n.kcal, n.carbs, n.protein, n.fat].some((v) => typeof v !== 'number') || n.fat > 1 || n.protein > 3) return null;
  const volume = (n.kcal - 4 * n.carbs - 4 * n.protein - 9 * n.fat) / (7 * 0.789);
  return volume >= 2 && volume <= 60 ? volume : null;
}
