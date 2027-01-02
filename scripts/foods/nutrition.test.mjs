// Run with: node --test scripts/foods/
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { expandUpcE, hasValidCheckDigit, isScannable, normaliseGtin } from './gtin.mjs';
import { CsvParser } from './io.mjs';
import { explainedBy, fillGap, impliedAlcohol, kcalFromKj, mayHoldSugarAlcohols, mendInconsistent, num, printsTrue, round, sameNumbers, trimPureFat, trimToWeight, verdict, zerosAreReal } from './nutrition.mjs';
import { betterRecord, full, labelFit, looksCopied, perServingMixUp, resolve } from './resolve.mjs';
import { cleanBrand, cleanName, isNonFood, nameKey, servingLabel, servingWeight, withoutBrand } from './text.mjs';
import { chooseReading, farFromAll, isSampleLabel, mayListNothing, newerPhoto } from './label-choice.mjs';
import { digitSlip, HouseholdWeights, judgeLabel, per100, secondLook, tooHeavy } from './label-weight.mjs';
import { everydayName, measureLabel } from './generic-text.mjs';
import { answer } from './census.mjs';
import { howStored, Restaurants } from './restaurant.mjs';
import { Typical, UsualCalories } from './typical.mjs';
import { plainFood, plainServing } from './plain.mjs';
import { ServingSizes } from './serving-size.mjs';

const oats = { kcal: 379, carbs: 67.7, protein: 13.2, fat: 6.5, fibre: 10.1, sugar: 1 };
const none = { kcal: null, carbs: null, protein: null, fat: null };

test('a missing number stays unknown', () => {
  for (const v of ['', ' ', null, undefined, 'abc', NaN]) assert.equal(num(v), null);
  assert.equal(num('0'), 0);
  assert.equal(round(null, 1), null);
  assert.equal(verdict({ ...oats, fat: null }), 'missing');
});

test('verdict sees impossible and contradictory numbers', () => {
  assert.equal(verdict(oats), 'ok');
  assert.equal(verdict({ ...oats, carbs: 482 }), 'impossible');
  assert.equal(verdict({ ...oats, kcal: 1586 }), 'impossible');
  assert.equal(verdict({ ...oats, kcal: 120 }), 'inconsistent');
  assert.equal(verdict({ kcal: 20, carbs: 90, protein: 0, fat: 0, fibre: 88 }), 'ok');
  assert.equal(verdict({ kcal: 231, carbs: 0, protein: 0, fat: 0, alcohol: 42 }), 'ok');
});

test('calories come from kJ only when they are missing and fit', () => {
  assert.equal(Math.round(kcalFromKj({ ...oats, kcal: null, kj: 1586 }).kcal), 379);
  assert.equal(kcalFromKj({ ...oats, kj: 1586 }), null);
  assert.equal(kcalFromKj({ ...oats, kcal: null, kj: 300 }), null);
});

test('gaps are filled only when calories leave no room', () => {
  assert.deepEqual(fillGap({ ...none, kcal: 42.2, protein: 0, fat: 0, sugar: 10.6 }).carbs, 10.6);
  assert.equal(fillGap({ ...none, kcal: 400, carbs: 50, protein: 10 }), null);
  assert.equal(fillGap({ ...none, kcal: 120 }), null);
  assert.equal(fillGap(none), null);
});

test('four zeros are believed for water, not for chicken', () => {
  assert.equal(zerosAreReal('Sparkling water, lime', '', 355), true);
  assert.equal(zerosAreReal('Chicken Alfredo', 'Meals', 155), false);
  assert.equal(zerosAreReal('Chicken Alfredo', '', null), false);
  assert.equal(zerosAreReal('Cooking oil', '', 0.25), true);
});

test('sugar alcohols explain low calories', () => {
  const gum = { kcal: 160, carbs: 70, protein: 0, fat: 0, sugar: null };
  assert.equal(verdict(gum), 'inconsistent');
  assert.equal(mayHoldSugarAlcohols(gum, 'Spearmint gum'), true);
  assert.equal(mayHoldSugarAlcohols(gum, 'Sugar-free mints'), true);
  assert.equal(mayHoldSugarAlcohols(gum, 'Gummy bears'), false);
  assert.equal(mayHoldSugarAlcohols({ ...gum, sugar: 0 }, 'Mints'), true);
  assert.equal(mayHoldSugarAlcohols({ ...gum, kcal: 40, sugar: 0 }, 'Drink mix'), false); // calories per serving
  assert.equal(verdict({ ...gum, sweetened: true }), 'ok');
  assert.equal(verdict({ ...gum, sugar: 60, sweetened: true }), 'inconsistent'); // sugar always counts
  assert.equal(verdict({ ...gum, kcal: 500, sweetened: true }), 'inconsistent'); // too high is not explained
});

test('estimates from the same product in another size', () => {
  const t = new Typical(nameKey);
  const blank = { name: 'Oat Rings', brand: 'Acme', n: {} };
  t.want(blank);
  t.learn({ name: 'Oat Rings', brand: 'Acme', n: { kcal: 380, carbs: 68, protein: 13, fat: 6 } });
  assert.equal(t.find(blank), null); // one sibling, nothing to compare
  assert.equal(t.find({ ...blank, n: { kcal: 380 } }).n.carbs, 68);
  assert.equal(t.find({ ...blank, n: { kcal: 200 } }), null); // contradicts what is known
  t.learn({ name: 'Oat Rings', brand: 'Acme', n: { kcal: 382, carbs: 68, protein: 13, fat: 6 } });
  assert.equal(t.find(blank).n.fat, 6);
  t.learn({ name: 'Oat Rings', brand: 'Acme', n: { kcal: 440, carbs: 60, protein: 13, fat: 16 } });
  assert.equal(t.find(blank), null); // siblings disagree
});

test('which record wins, and what is mended', () => {
  const fits = () => true;
  assert.equal(betterRecord({ n: { ...oats, carbs: 5 }, photo: 9 }, { n: oats, when: 1 })[1], 'off has net carbs');
  const per = Object.fromEntries(Object.entries(oats).map(([k, v]) => [k, v * 0.4]));
  assert.equal(betterRecord({ n: per, size: 40, photo: 9 }, { n: oats, size: 40, when: 1 })[1], 'off is per serving');
  const chips = { kcal: 536, carbs: 17, protein: 2, fat: 8, fibre: 1, sugar: 1 };
  assert.equal(Math.round(mendInconsistent(chips, 28, fits).n.carbs), 61);
  assert.equal(mendInconsistent({ kcal: 38, carbs: 60, protein: 10, fat: 11.5 }, null, fits).n.kcal, 380);
  assert.equal(mendInconsistent({ kcal: 133, carbs: 13, protein: 7, fat: 3 }, 15, fits), null); // agrees already
  assert.equal(mendInconsistent({ kcal: 33, carbs: 20, protein: 0, fat: 0 }, 5, fits).how, 'gap is label rounding');
  assert.equal(mendInconsistent({ kcal: 0, carbs: 20, protein: 0, fat: 0 }, 5, fits), null); // never 0 kcal beside real macros
  assert.equal(mendInconsistent({ kcal: 90, carbs: 57, protein: 10, fat: 25 }, 100, () => false), null);
  assert.equal(new UsualCalories().isOdd('honey', 5), false);
});

test('the missing calories of wine are alcohol', () => {
  assert.equal(Math.round(impliedAlcohol({ kcal: 85, carbs: 2.6, protein: 0.1, fat: 0 }, 'Cabernet Sauvignon', 'Wines')), 13);
  assert.equal(impliedAlcohol({ kcal: 85, carbs: 2.6, protein: 0.1, fat: 0 }, 'Oat bar', 'Snacks'), null);
  assert.equal(impliedAlcohol({ kcal: 45, carbs: 1, protein: 0, fat: 0 }, 'Root beer', 'Sodas'), null);
});

test('barcodes in every spelling meet', () => {
  assert.equal(expandUpcE('04252614'), '042100005264');
  assert.equal(normaliseGtin('04252614'), '0042100005264');
  assert.equal(normaliseGtin('042100005264'), '0042100005264');
  assert.equal(normaliseGtin('00042100005264'), '0042100005264');
  assert.equal(normaliseGtin('3017620422003'), '3017620422003');
  assert.equal(normaliseGtin('69565580').length, 13);
  assert.equal(normaliseGtin('92006869243968700359'), '92006869243968700359');
  assert.equal(normaliseGtin('abc'), null);
  assert.equal(isScannable('92006869243968700359', 5), false);
  assert.equal(isScannable('0042100005264'), true);
  assert.equal(isScannable('0042100005265'), false);
  assert.equal(normaliseGtin('0000'), null);
  assert.ok(hasValidCheckDigit('3017620422003'));
});

test('label rounding recognises label numbers', () => {
  const per100 = { kcal: 140 / 0.28, carbs: 16 / 0.28, protein: 3 / 0.28, fat: 7 / 0.28 };
  assert.equal(labelFit(per100, 28), 1);
  assert.ok(labelFit(per100, 40) < 0.6);
  assert.equal(labelFit(per100, null), null);
});

test('label numbers typed into the per 100 g column are put right', () => {
  const salami = { kcal: 100, carbs: 1, protein: 8, fat: 7 };
  assert.equal(Math.round(perServingMixUp(salami, 28).kcal), 357);
  assert.equal(perServingMixUp({ kcal: 357.14, carbs: 3.57, protein: 28.57, fat: 25 }, 28), null);
  assert.equal(perServingMixUp({ kcal: 400, carbs: 100, protein: 0, fat: 0 }, 4), null); // sugar: would be impossible
  assert.equal(perServingMixUp(salami, null), null);
});

test('a USDA copy is not a second opinion', () => {
  const usda = { kcal: 500, carbs: 57.14, protein: 10.71, fat: 25 };
  assert.equal(looksCopied({ ...usda }, usda), true);
  assert.equal(looksCopied({ kcal: 500, carbs: 57.142857, protein: 10.714286, fat: 25.3 }, usda), false);
  const typed = { kcal: 500, carbs: 57.142857142857, protein: 10.714285714286, fat: 25 };
  const go = (usdaMade) => resolve({ off: { n: typed, size: 28, usdaMade, when: 0 }, usda: [{ n: usda, size: 28, when: 1 }] }).checked;
  assert.equal(go(false), 'sources');
  assert.equal(go(true), null);
  assert.equal(go(null), null);
});

test('resolve: photo, then the complete source, then an honest blank', () => {
  const usda = [{ n: oats, size: 40, when: 1 }];
  const bad = { n: { ...oats, kcal: 40 }, size: 40, usdaMade: false, when: 2 };
  assert.equal(resolve({ off: bad, usda }).from, 'usda');
  assert.match(resolve({ off: bad }).why, /not repaired/);
  assert.equal(resolve({ off: null, usda: [] }).from, null);
  const label = { n: { ...oats, kcal: 370 }, size: 40, by: 'claude', sure: true, mark: true };
  assert.deepEqual(resolve({ off: bad, usda, label }).n.kcal, 370);
  assert.equal(resolve({ off: bad, usda, label }).checked, 'label');
  assert.equal(resolve({ off: bad, label: { ...label, by: 'ocr', mark: false } }).checked, null);
  const old = { n: { ...oats, kcal: 340, fat: 2 }, size: 40, when: 0 };
  // Two sound records that differ: the newer one, going by the photo, unless a rule about the numbers decides.
  assert.equal(resolve({ off: { ...old, usdaMade: false, photo: 0 }, usda }).from, 'usda');
  assert.equal(resolve({ off: { ...old, n: { ...oats, protein: 9, kcal: 360 }, usdaMade: true, photo: 9e9 }, usda }).from, 'off');
});

test('same numbers allows for rounding', () => {
  assert.ok(sameNumbers(oats, { ...oats, kcal: 385, carbs: 68 }));
  assert.ok(!sameNumbers(oats, { ...oats, kcal: 300 }));
});

test('names, brands and servings', () => {
  assert.equal(cleanName('BLACK 90 SECOND LENTILS, BLACK'), 'Black 90 Second Lentils');
  assert.equal(cleanName('Peanut Butter &amp; Jelly'), 'Peanut Butter & Jelly');
  assert.equal(cleanName('0012345678905'), null);
  assert.equal(cleanBrand('GREENLEAF STREET PRODUCTIONS, INC.'), 'Greenleaf Street Productions');
  assert.equal(cleanBrand('Kraft,Heinz'), 'Kraft');
  assert.equal(withoutBrand('Starbucks, Caffe Latte, Tall', 'Starbucks'), 'Caffe Latte, Tall');
  assert.equal(withoutBrand('Ritz crackers', 'Ritz'), 'Ritz crackers');
  assert.deepEqual(servingWeight('1.61 ONZ (45 g)'), { size: 45, unit: 'g' });
  assert.deepEqual(servingWeight('1 cup (240 ml)'), { size: 240, unit: 'ml' });
  assert.equal(servingWeight('1 cup'), null);
  assert.equal(servingLabel('2 COOKIES (30 g)'), '2 cookies');
  assert.equal(servingLabel('0.5 cup (125 g)'), '1/2 cup');
  assert.equal(servingLabel('30 g'), null);
  assert.equal(servingLabel('1 [image of a flowpack] (38 g)'), null);
  assert.equal(servingLabel('1 None'), null);
  assert.equal(servingLabel('1 slice (26 g/0.9oz)'), '1 slice');
  assert.equal(servingLabel('1 portion (16.9 fl oz)'), '16.9 fl oz');
  assert.equal(servingLabel('Quantity not specified (32g)'), null);
  assert.equal(servingLabel('1 slice null'), '1 slice');
  assert.equal(cleanName('organic GREEK YOGURT plain'), 'Organic Greek Yogurt plain');
  assert.equal(nameKey('Organic Garlic Powder 8 oz', null), nameKey('garlic powder', null));
  assert.ok(isNonFood('Healing ointment', 'Open Beauty Facts'));
  assert.ok(!isNonFood('Goat cheese', 'Cheeses'));
});

test('restaurant items are put right from their sizes, or left out', () => {
  assert.equal(howStored([[417, 77], [251, 128], [189, 170], [160, 201]]), 'scaled twice'); // Arby's curly fries
  assert.equal(howStored([[230, 100], [235, 200]]), 'as stored');
  assert.equal(howStored([[417, 77]]), null);
  const r = new Restaurants();
  const row = (name, kcal) => ({ code: '61916246242595345486827', by: 'openfoodfacts-contributors', name, n: { kcal, carbs: kcal / 8, protein: 0, fat: kcal / 18 } });
  for (let i = 0; i < 20; i++) r.learn(row(`Arby's, Item ${i}`, 200), 100, 'g');
  r.learn(row("Arby's, Curly Fries, Kids", 417), 77, 'g');
  r.learn(row("Arby's, Curly Fries, Large", 160), 201, 'g');
  assert.equal(Math.round(r.settle(row("Arby's, Curly Fries, Large", 160), 201, 'g', false).n.kcal), 322);
  assert.equal(r.settle(row("Arby's, Curly Fries, Large", 508), 100, 'g', false).n, null); // per item, no weight
  assert.equal(r.settle(row("Arby's, Roast Beef", 245), 219, 'g', false).n, null);
  assert.equal(r.settle(row('Oat bar, large', 400), 100, 'g', false), null); // not from that import
});

test('a lost serving size is found again in the numbers', () => {
  const s = new ServingSizes();
  for (let i = 0; i < 100; i++) { s.learn(28, ['nut']); s.learn(240, ['drink']); s.learn(34, ['candy']); }
  const n = { kcal: 180 / 0.34, carbs: 23 / 0.34, protein: 2 / 0.34, fat: 9 / 0.34 };
  assert.equal(s.guess(n, ['candy']).size, 34);
  assert.equal(s.guess({ kcal: 529, carbs: 67, protein: 5, fat: 26 }, ['candy']), null);
});

test('ordinary foods read like a menu', () => {
  assert.equal(everydayName('Cheese, cheddar'), 'Cheddar cheese');
  assert.equal(everydayName('Fish, salmon, Atlantic, farmed, raw'), 'Salmon, Atlantic, farmed, raw');
  assert.equal(measureLabel('1 medium (7" to 7-7/8" long)'), '1 medium');
  assert.equal(measureLabel('Quantity not specified'), null);
});

test('CSV with quotes, commas and newlines across chunks', () => {
  const p = new CsvParser();
  const rows = [...p.push('a,b\n"x ""y'), ...p.push('"", z",'), ...p.push('"1\n2"\n3,4'), ...p.end()];
  assert.deepEqual(rows, [['a', 'b'], ['x "y", z', '1\n2'], ['3', '4']]);
});

test('a label weight is distrusted when a digit slipped', () => {
  const h = new HouseholdWeights();
  for (let i = 0; i < 100; i++) { h.learn('2 tbsp', 28 + (i % 8)); h.learn('1 slice', 25 + (i % 30)); }
  h.settle();
  assert.deepEqual([digitSlip(47, 470), digitSlip(67, 671), digitSlip(30, 3), digitSlip(28, 30), digitSlip(2.5, 25)], [true, true, true, false, true]);
  const serving = full({ kcal: 120, carbs: 25, protein: 4, fat: 0.5 });
  const db = (size, w = size) => ({ n: per100({ kcal: 120, carbs: 25, protein: 4, fat: 0.5 }, w), size });
  const judge = (size, sources, more = {}) => { const j = judgeLabel({ serving, size, text: '1 slice', ...more }, sources, h); return [j.size, j.use, j.mark]; };
  assert.deepEqual(judge(47, [db(47)]), [47, true, true]);
  assert.deepEqual(judge(470, [db(47)]), [47, true, true]); // the database weight fits the numbers
  assert.deepEqual(judge(470, [{ n: per100({ kcal: 90, carbs: 10, protein: 1, fat: 5 }, 47), size: 47 }]), [470, false, false]); // it does not
  assert.deepEqual(judge(47, []), [47, true, true]);
  assert.deepEqual(judge(12, []), [12, false, false]); // 4 g of protein in a slice of 12 g, and 208% carbs
  assert.deepEqual(judge(400, []), [400, false, false]); // no slice weighs that
  assert.deepEqual(judge(47, [db(47)], { serving: { ...serving, carbs: 35 } }), [47, false, false]); // one number spoils the sum
  assert.deepEqual(judge(47, [db(47)], { serving: { ...serving, protein: null } }), [47, false, false]);
});

test('an old photo gives way only to a newer entry that something confirms', () => {
  const day = 86400;
  const old = { n: full({ kcal: 400, carbs: 60, protein: 10, fat: 13.3 }), size: 30, by: 'ocr', sure: true, mark: true, taken: 1000 * day };
  const now = { kcal: 450, carbs: 60, protein: 7, fat: 20 };
  const off = (more) => ({ n: { ...now, protein: 7.02 }, size: 30, us: true, usdaMade: false, photo: 0, edited: 0, ...more });
  const usda = (when) => [{ n: { ...now, kcal: 452.7, carbs: 60.61, fat: 20.4 }, size: 30, when }];
  assert.equal(resolve({ off: null, usda: usda(1100 * day), label: old }).checked, 'label'); // not clearly newer
  const alone = resolve({ off: null, usda: usda(3000 * day), label: old });
  assert.deepEqual([alone.from, alone.checked], ['label', null]);
  assert.equal(resolve({ off: off(), usda: usda(3000 * day), label: old }).checked, 'sources');
  assert.equal(resolve({ off: off({ edited: 2000 * day }), usda: usda(3000 * day), label: { ...old, taken: 0 } }).from, 'label'); // no date
});

const at = (size, kcal, carbs, protein, fat) => full(per100({ kcal, carbs, protein, fat }, size));

test('a newer nutrition photo takes the mark away, and wins only when the entry prints as a label', () => {
  const day = 86400;
  const label = { n: at(30, 120, 18, 3, 4), size: 30, by: 'ocr', photo: 3, sure: true, mark: true, taken: 1000 * day };
  const off = (n, more) => ({ n, size: 30, us: true, usdaMade: false, photo: 0, photoId: 9, labelPhoto: 1400 * day, edited: 0, ...more });
  const go = (o, usda = []) => { const r = resolve({ off: o, usda, label }); return [r.from, r.checked]; };
  const changed = at(30, 140, 20, 2, 6);
  assert.deepEqual(go(off(at(30, 120, 18, 3, 4))), ['label', 'label']); // same numbers
  assert.deepEqual(go(off(changed)), ['off', null]);
  assert.deepEqual(go(off(changed, { labelPhoto: 1100 * day })), ['label', null]); // not half a year
  assert.deepEqual(go(off(changed, { photoId: '3' })), ['label', 'label']); // the very photo that was read
  assert.deepEqual(go(off(at(30, 97.5, 12.3, 2.3, 4.2))), ['label', null]); // no label prints that
  assert.deepEqual(go(off(at(30, 120, 18, 3, 6))), ['label', null]); // one number differs: a typing slip as likely
  assert.deepEqual(go(off({})), ['label', null]); // nothing to compare with
  const usda = [{ n: label.n, size: 30, when: 0 }];
  assert.equal(newerPhoto(label, off(changed, { edited: 1390 * day }), [label.n]).wins, true);
  assert.deepEqual(go(off(changed, { edited: 1900 * day }), usda), ['label', null]); // edited later, USDA has the reading
  assert.equal(newerPhoto({ ...label, taken: 0 }, off(changed)), null);
});

test('a reading unlike every other record earns no mark, and gives way where the photo is likely of another product', () => {
  const pecans = { n: at(28, 160, 4, 2.5, 15), size: 28, by: 'claude', claude: true, photo: 1, sure: true, mark: true, taken: 0 };
  const usda = (n) => [{ n, size: 28, when: 1 }];
  const beans = at(28, 30, 6, 1, 0);
  const off = (n, more) => ({ n, size: 28, us: true, usdaMade: null, photo: 0, edited: 0, ...more });
  const go = (o, u, l = pecans) => { const r = resolve({ off: o, usda: u, label: l }); return [r.from, r.checked]; };
  assert.deepEqual(go(off(beans), []), ['label', null]);
  assert.deepEqual(go(null, usda(beans)), ['label', null]);
  assert.deepEqual(go(off(beans, { short: true }), usda(beans)), ['usda', null]);
  assert.deepEqual(go(off(beans), usda(beans), { ...pecans, mark: false }), ['usda', null]);
  assert.deepEqual(go(off(beans), usda(at(28, 160, 4, 2.5, 15))), ['label', 'label']); // one record agrees
  // Everything out by the same factor is a serving mix-up, not another product.
  assert.equal(farFromAll(pecans, [at(56, 160, 4, 2.5, 15)]), false);
  assert.equal(farFromAll(pecans, [{}]), false);
});

test('of several photos the newest wins, unless only an older one is confirmed', () => {
  const day = 86400;
  const read = (photo, taken, kcal, fat, more) => ({ by: 'ocr', claude: false, photo, taken: taken * day, size: 30, each: null, serving: full({ kcal, carbs: 18, protein: 3, fat }), ...more });
  const a = read(1, 1000, 120, 4);
  const b = read(2, 1100, 160, 8);
  const is = (r) => [r.photo, r.confirmed, r.disputed];
  assert.deepEqual(is(chooseReading([a])), [1, false, false]);
  assert.deepEqual(is(chooseReading([a, b])), [2, false, true]);
  assert.deepEqual(is(chooseReading([b, a])), [2, false, true]);
  assert.deepEqual(is(chooseReading([a, b], [at(30, 160, 18, 3, 8)])), [2, false, false]); // a database backs the newer
  assert.deepEqual(is(chooseReading([a, b], [at(30, 120, 18, 3, 4)])), [1, false, true]); // or the older, less than half a year apart
  assert.deepEqual(is(chooseReading([a, { ...b, taken: 1400 * day }], [at(30, 120, 18, 3, 4)])), [2, false, true]); // the label has changed since
  assert.deepEqual(is(chooseReading([a, b, read(3, 900, 120, 4)])), [1, true, true]);
  assert.deepEqual(is(chooseReading([a, { ...a, photo: 5, taken: 1200 * day }])), [5, true, false]);
  assert.equal(chooseReading([a, { ...b, size: null }]).photo, 1); // complete before newer
  assert.equal(chooseReading([read(1, 1000, 120, 4, { by: 'claude', claude: true }), read(1, 1000, 130, 5)]).by, 'claude'); // same photo: by eye
  const r = resolve({ off: null, usda: [], label: { ...chooseReading([a, b]), n: at(30, 160, 18, 3, 8), sure: true, mark: true } });
  assert.deepEqual([r.from, r.checked], ['label', null]);
});

test('the FDA sample label is nobody\'s label', () => {
  const sample = { kcal: 230, carbs: 37, protein: 3, fat: 8, fibre: 4, sugar: 12 };
  assert.equal(isSampleLabel(sample, 55), true);
  assert.equal(isSampleLabel({ ...sample, sugar: 9 }, 55), false);
  assert.equal(isSampleLabel(sample, 60), false);
  assert.equal(isSampleLabel(null, 55), false);
});

test('plain water, salt and spices are known without a label', () => {
  const kind = (name, cats, more = {}) => plainFood({ name, cats, cat: cats?.split(',').at(-1), ...more })?.kind ?? null;
  assert.equal(kind('Cristaline', 'Non-alcoholic beverages,Waters,Spring waters,Unsweetened beverages'), 'water');
  assert.equal(kind(null, 'Beverages,Waters,Natural mineral waters'), 'water');
  assert.equal(kind('Purified drinking water', ''), 'water');
  assert.equal(kind('Eau minérale naturelle', ''), 'water');
  assert.equal(kind('Dasani', 'Beverages,Waters'), 'water');
  for (const [name, cats] of [['Coconut water', 'Waters'], ['Sparkling Ice', 'Carbonated waters'], ['Lemon sparkling water', 'Waters'], ['Tonic water', 'Waters'],
    ['Vitamin water', 'Waters'], ['Tuna in water', 'Canned fish'], ['Next Level', 'Waters'], [null, 'Waters'], ['Watermelon', 'Fruits'], ['Water', 'Flavored waters'], ['Pale ale', 'Beers'], ['White wine', 'Wines']]) assert.equal(kind(name, cats), null, name);
  assert.equal(kind('Himalayan Pink Salt', 'Salts'), 'salt');
  assert.equal(kind('Sea Salt', 'Potato crisps'), null);
  assert.equal(kind('Garlic salt', 'Salts'), null);
  assert.deepEqual(plainFood({ name: 'Ground Cinnamon', cats: 'Spices', cat: 'Spices' }), { kind: 'spice', record: 171320 });
  assert.equal(kind('Cinnamon sugar', 'Spices'), null);
  assert.equal(kind('Cinnamon', 'Breakfast cereals'), null);
  assert.equal(kind('Classic Roast Ground Coffee', 'Coffees'), null);
});

test('foods with one ingredient take the USDA numbers, anything more does not', () => {
  const kind = (name, cats = '', more = {}) => plainFood({ name, cats, cat: cats.split(',').at(-1), ...more })?.kind ?? null;
  assert.equal(kind('Green Tea', 'Teas in tea-bags'), 'tea');
  assert.equal(kind('Earl Grey Tea', 'Teas in tea-bags'), null); // flavoured
  assert.equal(kind('Peppermint Herbal Tea', 'Herbal teas', { quantity: '24 g' }), 'tea');
  for (const [name, cats, more] of [['Green Tea', 'Teas', { quantity: '500 ml' }], ['Green Tea', 'Teas', {}], ['Green Tea', 'Iced teas', { quantity: '20 ct' }], ['Honey Green Tea', 'Teas in tea-bags', {}], ['Matcha Green Tea Powder', 'Teas', { quantity: '30 g' }]]) assert.equal(kind(name, cats, more), null, name);
  assert.equal(kind('Large Brown Eggs Grade A', 'Eggs'), 'eggs');
  for (const [name, cats, more] of [['Large Eggs', 'Eggs', { brand: "Egg-Land's Best" }], ['Mini Eggs', 'Chocolate eggs'], ['Liquid Egg Whites', 'Eggs'], ['Chocolate Eggs', '']]) assert.equal(kind(name, cats, more), null, name);
  assert.equal(kind('Pure Cane Sugar', 'Sugars'), 'white or cane sugar');
  assert.equal(kind('Light Brown Sugar', 'Sugars'), 'brown sugar');
  assert.equal(kind('Brown Sugar Cinnamon', 'Pastries'), null);
  assert.equal(kind('Extra Virgin Olive Oil', 'Olive oils'), 'olive oil');
  assert.equal(kind('Garlic Infused Olive Oil', 'Olive oils'), null);
  assert.equal(kind('Apple Cider Vinegar', 'Vinegars'), 'cider vinegar');
  assert.equal(kind('Apple Cider Vinegar Gummies', 'Supplements'), null);
  assert.equal(kind('Distilled White Vinegar', 'Vinegars'), 'distilled vinegar');
  assert.equal(kind('Corn Starch', 'Starches'), 'corn starch');
  assert.equal(kind('All Purpose Flour', 'Wheat flours'), 'all-purpose flour');
  assert.equal(kind('Gluten Free All Purpose Flour', 'Flours'), null);
  assert.equal(kind('Unsalted Butter', 'Butters'), 'butter');
  assert.equal(kind('Peanut Butter', 'Peanut butters'), null);
  // Measured and not good enough: packs of the same name differ too much.
  for (const [name, cats] of [['Ground Coffee', 'Ground coffees'], ['Instant Coffee', 'Instant coffees'], ['Blueberries', 'Fresh blueberries'], ['White Rice', 'Rices'], ['Vodka', 'Vodkas'], ['Whole Milk', 'Milks']]) assert.equal(kind(name, cats), null, name);
});

test('a plain food keeps its own serving only when it is a likely one', () => {
  const oil = plainFood({ name: 'Extra Virgin Olive Oil', cats: 'Olive oils', cat: 'Olive oils' });
  const usual = { sv: 13.5, su: 'g', sl: '1 tbsp' };
  assert.deepEqual(plainServing(oil, { sv: 15, su: 'ml', sl: '1 tbsp' }, usual), { sv: 15, su: 'ml', sl: '1 tbsp', factor: 0.92 });
  assert.deepEqual(plainServing(oil, { sv: 500, su: 'ml', sl: null }, usual), { sv: 14, su: 'g', sl: '1 tbsp', factor: 1 });
  const eggs = plainFood({ name: 'Eggs', cats: 'Eggs', cat: 'Eggs' });
  assert.equal(plainServing(eggs, { sv: 1, su: 'g', sl: null }, { sv: 50, su: 'g', sl: '1 large' }).sv, 50);
  assert.equal(plainServing(eggs, { sv: 56, su: 'g', sl: '1 egg' }, { sv: 50, su: 'g', sl: '1 large' }).sv, 56);
  const tea = plainFood({ name: 'Green Tea', cats: 'Teas in tea-bags', cat: 'Teas in tea-bags' });
  assert.equal(plainServing(tea, { sv: 2, su: 'g', sl: '1 bag' }, usual).sv, 2);
  assert.equal(plainServing(tea, { sv: null, su: 'g', sl: null }, usual).su, 'ml');
});

test('a label is true when its own rounding explains it', () => {
  assert.equal(printsTrue({ kcal: 130, carbs: 0, protein: 0, fat: 14 }, 14), true);
  assert.equal(printsTrue({ kcal: 5, carbs: 2, protein: 0, fat: 0 }, 2.5), true);
  assert.equal(printsTrue({ kcal: 250, carbs: 20, protein: 3, fat: 5 }, 30), false); // 137 by the macros
  assert.equal(printsTrue({ kcal: 60, carbs: 17, protein: 0, fat: 0 }, 12), false); // heavier than the serving
  assert.equal(printsTrue({ kcal: null, carbs: 1, protein: 0, fat: 0 }, 12), false);
  assert.equal(printsTrue({ kcal: 5, carbs: 1, protein: 0, fat: 0 }, null), false);
});

test('rounding above what food can hold is taken off', () => {
  const oil = trimPureFat({ kcal: 923, carbs: 0, protein: 0, fat: 100 });
  assert.equal(oil.kcal, 900);
  assert.equal(verdict(oil), 'ok');
  for (const n of [{ kcal: 923, carbs: 20, protein: 0, fat: 80 }, { kcal: 3700, carbs: 0, protein: 0, fat: 100 }, oats]) assert.equal(trimPureFat(n), n);
  const gelatin = trimToWeight({ kcal: 400, carbs: 0, protein: 111, fat: 0 });
  assert.ok(Math.abs(gelatin.protein - 100) < 1e-9);
  assert.equal(trimToWeight(oats).carbs, oats.carbs);
});

test('small gaps are rounding only where the numbers print as a label', () => {
  const n = { kcal: 100, carbs: 40, protein: 0, fat: 0 }; // 5 kcal and 2 g in 5 g
  assert.equal(mendInconsistent(n, 5, () => true)?.how, 'gap is label rounding');
  assert.equal(mendInconsistent(n, 5, () => false), null);
  assert.equal(mendInconsistent(n, 30, () => true), null);
  assert.equal(mendInconsistent({ kcal: 500, carbs: 100, protein: 0, fat: 0 }, 30, () => true), null); // a little too high: mostly wrong
});

test('a reading not good enough to win may fill a product without numbers', () => {
  const zero = { kcal: 0, carbs: 0, protein: 0, fat: 0 };
  assert.deepEqual([secondLook({ serving: zero, size: 50 }, [{ n: null, size: 5 }])].map((r) => [r.how, r.size]), [['all zeros', 5]]);
  assert.equal(secondLook({ serving: zero, size: 5 }, [{ n: oats, size: 5 }]), null);
  const candy = { kcal: 5, carbs: 2, protein: 0, fat: 0 };
  assert.equal(secondLook({ serving: candy, size: 2.5 }, []).how, 'true within label rounding');
  const odd = { kcal: 110, carbs: 20, protein: 2, fat: 0 }; // 88 by the macros
  assert.equal(secondLook({ serving: odd, size: 30 }, []), null);
  assert.equal(secondLook({ serving: odd, size: 30 }, [{ n: per100(odd, 30), size: 30 }]).how, 'same as the entry');
  assert.equal(secondLook({ serving: { ...candy, fat: null }, size: 2.5 }, []), null);
  assert.equal(secondLook({ serving: candy, size: null }, []), null);

  const spare = secondLook({ serving: candy, size: 2.5 }, []);
  const label = { by: 'ocr', size: 2.5, n: null, sure: false, mark: false, spare };
  const alone = resolve({ off: null, usda: [], label });
  assert.equal(alone.from, 'label');
  assert.equal(alone.checked, null);
  assert.equal(verdict(alone.n), 'ok');
  assert.equal(resolve({ off: { n: oats, size: 40 }, usda: [], label }).from, 'off');
  assert.equal(resolve({ off: null, usda: [{ n: oats, size: 40, when: 0 }], label }).from, 'usda');
});

test('a spoon that weighs as much as the jar is not believed', () => {
  assert.equal(tooHeavy('1 Tbsp', 138), true);
  assert.equal(tooHeavy('1/4 cup', 350), true);
  assert.equal(tooHeavy('1/4 tsp', 9), true);
  for (const [text, size] of [['1 Tbsp', 21], ['1 tsp', 15], ['1 tsp', 30], ['1 cup', 425], ['2 fl oz', 360], ['1 bar', 300], [null, 300]]) assert.equal(tooHeavy(text, size), false, text);
  const homes = new HouseholdWeights();
  const ghee = { serving: { kcal: 110, carbs: 0, protein: 0, fat: 13, fibre: null, sugar: null }, size: 138, text: '1 Tbsp' };
  assert.equal(judgeLabel(ghee, [], homes).use, false);
  assert.equal(secondLook(ghee, []), null);
  // An entry copied from the same label agrees, which proves nothing.
  const copied = judgeLabel(ghee, [{ n: { kcal: 80, carbs: 0, protein: 0, fat: 9.4 }, size: 138 }], homes);
  assert.equal(copied.mark, false);
  const syrup = { serving: { kcal: 45, carbs: 11, protein: 0, fat: 0, fibre: null, sugar: null }, size: 355, text: '1 Tbsp' };
  const mended = judgeLabel(syrup, [{ n: null, size: 13 }], homes);
  assert.deepEqual([mended.size, mended.use, mended.mark], [13, true, false]);
});

test('a photo of popcorn does not replace strawberries', () => {
  const berries = { n: { kcal: 45, carbs: 11, protein: 1, fat: 0, fibre: null, sugar: null }, size: 100 };
  const popcorn = { by: 'ocr', size: 33, sure: true, mark: true, n: { kcal: 485, carbs: 54.5, protein: 7.6, fat: 27.3, fibre: null, sugar: null } };
  assert.equal(resolve({ off: berries, usda: [], label: { ...popcorn, odd: true } }).from, 'off');
  assert.equal(resolve({ off: berries, usda: [], label: popcorn }).from, 'label'); // nothing known about the name: the photo stays, unmarked
  assert.equal(resolve({ off: berries, usda: [], label: popcorn }).checked, null);
  assert.equal(resolve({ off: { ...berries, odd: true }, usda: [], label: { ...popcorn, odd: true } }).from, 'label');
});

test('what a reader noted about a label counts', () => {
  const bar = { kcal: 133, carbs: 40, protein: 11, fat: 6.7 }; // 264 by the macros
  assert.equal(verdict(bar), 'inconsistent');
  for (const why of ['allulose', 'sugar alcohol', 'acid', 'EU fibre', 'alcohol']) assert.equal(verdict({ ...bar, ...explainedBy(bar, why) }), 'ok', why);
  const beer = { kcal: 42, carbs: 3.9, protein: 0.3, fat: 0 };
  assert.ok(Math.abs(explainedBy(beer, 'alcohol').alcohol - 4.6) < 0.1);
  assert.deepEqual(explainedBy(oats, undefined), {});
  const homes = new HouseholdWeights();
  const keto = { serving: { ...bar }, size: 100, claude: true };
  assert.equal(judgeLabel(keto, [], homes).use, false);
  const used = judgeLabel({ ...keto, flags: explainedBy(bar, 'allulose') }, [], homes);
  assert.deepEqual([used.use, used.mark], [true, false]);
});

test('numbers and weights that were not printed earn no mark', () => {
  for (const name of ['Zinc 50mg', 'L-Glutamine Powder', null]) assert.equal(mayListNothing(name), true, name);
  for (const name of ['Whey Protein', 'Immune Gummies', 'Protein Shake Blueberry']) assert.equal(mayListNothing(name), false, name);
  const homes = new HouseholdWeights();
  const cola = { serving: { kcal: 90, carbs: 24, protein: 0, fat: 0, fibre: 0, sugar: 24 }, size: 222, text: '1 can' };
  assert.equal(judgeLabel(cola, [], homes).mark, true);
  assert.equal(judgeLabel({ ...cola, assumed: true }, [], homes).mark, false);
  assert.equal(judgeLabel({ ...cola, packWeight: true }, [], homes).mark, false);
  assert.equal(judgeLabel({ ...cola, packWeight: true }, [{ n: per100(cola.serving, 222), size: null }], homes).mark, true);
  const n = { ...full(oats) };
  assert.equal(resolve({ off: { n: oats, size: 40 }, usda: [], label: { by: 'ocr', each: n, n, sure: true } }).checked, 'label');
  assert.equal(resolve({ off: { n: oats, size: 40 }, usda: [], label: { by: 'ocr', each: n, n, sure: true, assumed: true } }).checked, null);
  const zero = { kcal: 0, carbs: 0, protein: 0, fat: 0, fibre: null, sugar: null };
  assert.deepEqual(secondLook({ serving: zero, size: null }, []), { n: zero, size: null, how: 'all zeros' });
  assert.equal(secondLook({ serving: zero, size: null }, [{ n: oats, size: null }]), null);
  assert.equal(secondLook({ serving: { ...zero, sugar: 3 }, size: null }, []), null);
});

test('census counts blanks and nonsense', () => {
  assert.equal(answer(none, null), 'empty');
  assert.equal(answer(oats, 40), 'ok');
  assert.equal(answer({ ...oats, carbs: 200 }, 40), 'wrong');
});
