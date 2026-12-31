import { expect, it } from 'vitest';
import { hasGoodMatch, packFoodToExternal, sameBarcode } from './pack-foods';
import { packFood } from './test/food-pack-fixtures';

it('gives a pack food numbers for its serving and keeps its household measure', () => {
  expect(packFoodToExternal(packFood('Oats', { measures: [{ label: '1 cup', gramWeight: 80 }] }))).toMatchObject({
    servingSize: 40, servingUnit: 'g', calories: 152, carbsG: 27.1, proteinG: 5.3, fatG: 2.6,
    source: 'openfoodfacts', sourceId: '0012345678905', barcode: '0012345678905',
    measures: [{ label: '1/2 cup', gramWeight: 40 }, { label: '1 cup', gramWeight: 80 }],
  });
});

it('uses 100 g when no serving is stated and leaves an unknown number unknown', () => {
  const external = packFoodToExternal(packFood('Oats', {
    servingSize: null, servingLabel: null,
    per100: { calories: 380, carbsG: null, proteinG: 0, fatG: null, fiberG: null, sugarG: null },
  }));
  expect(external).toMatchObject({ servingSize: 100, calories: 380, carbsG: null, proteinG: 0, fatG: null });
  expect(external).not.toHaveProperty('measures');
});

it.each([
  ['oat', 'Rolled Oats', null, true],
  ['quaker oats', 'Rolled Oats', 'Quaker', true],
  ['bananas', 'Banana, raw', null, true],
  ['creme brulee', 'Cr\u00e8me br\u00fbl\u00e9e', null, true],
  ['quaker oats', 'Rolled Oats', 'Mill', false],
  ['oat', 'Goat cheese', null, false],
])('judges whether %s is answered by %s (%s)', (query, name, brand, good) => {
  expect(hasGoodMatch(query, [packFoodToExternal(packFood(name, { brand }))])).toBe(good);
});

it('does not call a match without calories good', () => {
  const blank = packFood('Oats', { per100: { calories: null, carbsG: null, proteinG: null, fatG: null, fiberG: null, sugarG: null } });
  expect(hasGoodMatch('oats', [packFoodToExternal(blank)])).toBe(false);
});

it('matches zero-padded barcodes and never matches a missing one', () => {
  expect(sameBarcode('012345678905', '0012345678905')).toBe(true);
  expect(sameBarcode(null, null)).toBe(false);
  expect(sameBarcode('0', '00')).toBe(false);
});
