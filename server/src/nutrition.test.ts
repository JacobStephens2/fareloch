import { describe, it, expect } from 'vitest';
import {
  macrosOf,
  scaleMacros,
  recipePerServing,
  roundMacros,
  unitScale,
  caloriesFromMacros,
  mealPulseStatus,
  phaseTargetPresets,
  isZeroFood,
  settlePer100,
} from './nutrition';

const oats = { calories: 150, carbs_g: 27, protein_g: 5, fat_g: 2.5 };
const milk = { calories: 103, carbs_g: 12.2, protein_g: 8.1, fat_g: 2.4 };

const noManual = {
  manual_calories: null,
  manual_carbs_g: null,
  manual_protein_g: null,
  manual_fat_g: null,
};

describe('phaseTargetPresets', () => {
  it.each([
    ['lean-gain', {
      rest: { calories: 2600, carbsG: 310, proteinG: 160, fatG: 80 },
      workout: { calories: 2900, carbsG: 385, proteinG: 160, fatG: 80 },
    }],
    ['maintenance', {
      rest: { calories: 2401, carbsG: 272, proteinG: 155, fatG: 77 },
      workout: { calories: 2701, carbsG: 347, proteinG: 155, fatG: 77 },
    }],
    ['mini-cut', {
      rest: { calories: 2095, carbsG: 203, proteinG: 170, fatG: 67 },
      workout: { calories: 2347, carbsG: 266, proteinG: 170, fatG: 67 },
    }],
  ] as const)('gives consistent whole-integer targets for %s at 160 lbs', (phase, expected) => {
    expect(phaseTargetPresets(160, phase)).toEqual(expected);
  });

  it.each([
    ['lean-gain', {
      rest: { calories: 2852, carbsG: 339, proteinG: 176, fatG: 88 },
      workout: { calories: 3152, carbsG: 414, proteinG: 176, fatG: 88 },
    }],
    ['maintenance', {
      rest: { calories: 2632, carbsG: 299, proteinG: 170, fatG: 84 },
      workout: { calories: 2932, carbsG: 374, proteinG: 170, fatG: 84 },
    }],
    ['mini-cut', {
      rest: { calories: 2298, carbsG: 222, proteinG: 186, fatG: 74 },
      workout: { calories: 2550, carbsG: 285, proteinG: 186, fatG: 74 },
    }],
  ] as const)('scales %s to a fractional saved weight of 175.5 lbs', (phase, expected) => {
    expect(phaseTargetPresets(175.5, phase)).toEqual(expected);
  });

  it.each([undefined, 0, -10, NaN, Infinity])('uses 160 lbs when weight is %s', (weight) => {
    for (const phase of ['lean-gain', 'maintenance', 'mini-cut'] as const) {
      expect(phaseTargetPresets(weight!, phase)).toEqual(phaseTargetPresets(160, phase));
    }
  });
});

describe('mealPulseStatus', () => {
  const target = { calories: 600, carbsG: 75, proteinG: 40, fatG: 20 };

  it('leaves an all-zero meal without a status', () => {
    expect(mealPulseStatus({ calories: 0, carbsG: 0, proteinG: 0, fatG: 0 }, target)).toBe('');
  });

  it('is on track when calories and protein both reach 85% of their targets', () => {
    expect(mealPulseStatus({ calories: 510, carbsG: 60, proteinG: 34, fatG: 16 }, target)).toBe('on-track');
  });

  it.each([
    ['high-calorie, low-protein pastry', { calories: 650, carbsG: 100, proteinG: 6, fatG: 25 }],
    ['lean protein-pulse snack', { calories: 200, carbsG: 12, proteinG: 34, fatG: 2 }],
    ['50% of calories only', { calories: 300, carbsG: 60, proteinG: 0, fatG: 6 }],
    ['50% of protein only', { calories: 80, carbsG: 0, proteinG: 20, fatG: 0 }],
    ['calories just below 85%', { calories: 509.9, carbsG: 60, proteinG: 40, fatG: 16 }],
    ['protein just below 85%', { calories: 600, carbsG: 75, proteinG: 33.9, fatG: 20 }],
  ])('is partial for %s', (_label, logged) => {
    expect(mealPulseStatus(logged, target)).toBe('partial');
  });

  it.each([
    ['both calories and protein just below 50%', { calories: 299.9, carbsG: 30, proteinG: 19.9, fatG: 10 }],
    ['only carbs logged', { calories: 0, carbsG: 10, proteinG: 0, fatG: 0 }],
    ['only fat logged', { calories: 0, carbsG: 0, proteinG: 0, fatG: 10 }],
  ])('is low for %s', (_label, logged) => {
    expect(mealPulseStatus(logged, target)).toBe('low');
  });
});

describe('food x servings', () => {
  it('scales a food and stores it rounded to 0.1', () => {
    const logged = roundMacros(scaleMacros(macrosOf(milk), 1.37), 'stored');
    expect(logged).toEqual({ calories: 141.1, carbsG: 16.7, proteinG: 11.1, fatG: 3.3 });
  });
});

describe('recipePerServing', () => {
  it('sums ingredients and divides by total servings, unrounded', () => {
    const perServing = recipePerServing(
      { total_servings: 3, ...noManual },
      [
        { food: oats, servings: 2 },
        { food: milk, servings: 1 },
      ],
    );
    expect(perServing.calories).toBeCloseTo(403 / 3, 10);
    expect(perServing.carbsG).toBeCloseTo(66.2 / 3, 10);
    expect(perServing.proteinG).toBeCloseTo(18.1 / 3, 10);
    expect(perServing.fatG).toBeCloseTo(7.4 / 3, 10);
  });

  it('totals the same food used twice row by row with its own servings', () => {
    const perServing = recipePerServing(
      { total_servings: 1, ...noManual },
      [
        { food: oats, servings: 1 },
        { food: oats, servings: 0.5 },
      ],
    );
    expect(perServing).toEqual({ calories: 225, carbsG: 40.5, proteinG: 7.5, fatG: 3.75 });
  });

  it('uses manual macros over ingredients, counting blank manual grams as 0', () => {
    const perServing = recipePerServing(
      {
        total_servings: 4,
        manual_calories: 800,
        manual_carbs_g: 100,
        manual_protein_g: null,
        manual_fat_g: null,
      },
      [{ food: oats, servings: 10 }],
    );
    expect(perServing).toEqual({ calories: 200, carbsG: 25, proteinG: 0, fatG: 0 });
  });

  it('keeps manual macros when calories are 0', () => {
    const perServing = recipePerServing(
      {
        total_servings: 1,
        manual_calories: 0,
        manual_carbs_g: null,
        manual_protein_g: null,
        manual_fat_g: null,
      },
      [{ food: oats, servings: 1 }],
    );
    expect(perServing).toEqual({ calories: 0, carbsG: 0, proteinG: 0, fatG: 0 });
  });

  it('counts a zero-servings row as zero, not as one serving', () => {
    const perServing = recipePerServing(
      { total_servings: 1, ...noManual },
      [
        { food: oats, servings: 0 },
        { food: oats, servings: 2 },
      ],
    );
    expect(perServing).toEqual({ calories: 300, carbsG: 54, proteinG: 10, fatG: 5 });
  });

  it('treats total servings of 0 or null as 1', () => {
    const ingredients = [{ food: oats, servings: 2 }];
    const expected = { calories: 300, carbsG: 54, proteinG: 10, fatG: 5 };
    expect(recipePerServing({ total_servings: 0, ...noManual }, ingredients)).toEqual(expected);
    expect(recipePerServing({ total_servings: null, ...noManual }, ingredients)).toEqual(expected);
  });

  it('counts null food macros as 0', () => {
    const perServing = recipePerServing(
      { total_servings: 1, ...noManual },
      [
        { food: { calories: 50, carbs_g: null, protein_g: null, fat_g: null }, servings: 2 },
        { food: oats, servings: 1 },
      ],
    );
    expect(perServing).toEqual({ calories: 250, carbsG: 27, proteinG: 5, fatG: 2.5 });
  });
});

describe('macrosOf', () => {
  it('reads snake_case columns and counts null or missing as 0', () => {
    expect(macrosOf(milk)).toEqual({ calories: 103, carbsG: 12.2, proteinG: 8.1, fatG: 2.4 });
    expect(macrosOf({ calories: null, carbs_g: 4 })).toEqual({ calories: 0, carbsG: 4, proteinG: 0, fatG: 0 });
  });
});

describe('roundMacros', () => {
  const m = { calories: 134.3333, carbsG: 22.0666, proteinG: 6.0333, fatG: 2.4666 };

  it('display rounding gives whole kcal and 0.1 g', () => {
    expect(roundMacros(m, 'display')).toEqual({ calories: 134, carbsG: 22.1, proteinG: 6, fatG: 2.5 });
  });

  it('stored rounding gives 0.1 for every field', () => {
    expect(roundMacros(m, 'stored')).toEqual({ calories: 134.3, carbsG: 22.1, proteinG: 6, fatG: 2.5 });
  });
});

describe('unitScale', () => {
  it('is the measure gram weight over the food serving size', () => {
    expect(unitScale(240, 100)).toBe(2.4);
  });

  it('treats a zero serving size as 1', () => {
    expect(unitScale(30, 0)).toBe(30);
  });
});

describe('caloriesFromMacros', () => {
  it('is c*4 + p*4 + f*9 rounded to a whole number', () => {
    expect(caloriesFromMacros(20, 10, 5)).toBe(165);
    expect(caloriesFromMacros(10.3, 2.2, 1.1)).toBe(60);
  });
});

describe('isZeroFood', () => {
  it.each([
    'Water', 'Water, bottled, generic', 'Beverages, water, tap, drinking', 'Dasani Purified Water 16.9 fl oz', 'Lime Sparkling Water',
    'Zero Sugar Seltzer', 'Club Soda', 'Coffee, black', 'Brewed Coffee', 'Cold Brew Coffee, unsweetened', 'Green Tea', 'Earl Grey Tea',
    'Unsweetened Iced Tea', 'Diet Coke', 'Coca-Cola Coke Zero Sugar 12 oz', 'Sugar-Free Root Beer', 'Diet Tonic Water', 'Sea Salt', 'Salt, table',
    'Stevia Leaf Extract', "Sweet'N Low", 'Zero Calorie Sweetener Packets',
  ])('%s holds nothing', name => expect(isZeroFood(name)).toBe(true));

  it.each([
    'Oat drink', 'Coconut Water', 'Tonic Water', 'Water Crackers', 'Water chestnuts', 'Watermelon', 'Tuna in Water', 'Ham, added water',
    'Hard Seltzer', 'Sparkling Water with Juice', 'Coffee Creamer', 'Iced Coffee Latte', 'Iced Tea', 'Sweet Tea', 'Chai Tea Latte', 'Cola',
    'Diet Root Beer Float', 'Zero Sugar Candy', 'Salt and Vinegar Chips', 'Salted Peanuts', 'Splenda Brown Sugar Blend', 'Diet Bread', '',
  ])('%s may hold something', name => expect(isZeroFood(name)).toBe(false));
});

describe('settlePer100 with sugar alcohols nobody stated', () => {
  const facts = (calories: number, carbsG: number, proteinG: number, fatG: number, sugarG: number | null) =>
    ({ calories, carbsG, proteinG, fatG, sugarG, fiberG: null });
  it.each([
    ['Chewing Gum', facts(160, 70, 0, 0, null)],
    ['Polar Ice', facts(160, 70, 0, 0, 0)],
    ['Sugar-Free Dark Chocolate', facts(380, 55, 5, 30, 0)],
    // Named ones keep even very low calories.
    ['Sugar-Free Mints', facts(40, 95, 0, 0, 0)],
    ['Polar Ice at the limit', facts(105, 70, 0, 0, 0)],
  ])('keeps the calories of %s', (name, stated) => expect(settlePer100(stated, { name })).toEqual(stated));

  it.each([
    ['Polar Ice', facts(104, 70, 0, 0, 0)],
    ['Corn Starch', facts(30, 88, 0.3, 0, 0)],
  ])('does not know the calories of %s when only its numbers suggest sugar alcohols and they are very low', (name, stated) =>
    expect(settlePer100(stated, { name })).toEqual({ ...stated, calories: null }));

  it('keeps a true 0 kcal and calories that stated fibre explains', () => {
    expect(settlePer100(facts(0, 100, 0, 0, 0), { name: 'Crystals' }).calories).toBe(0);
    expect(settlePer100({ ...facts(20, 85, 0, 0, 0), fiberG: 80 }, { name: 'Husks' }).calories).toBe(20);
  });

  it.each([
    ['Corn Flakes', facts(120, 84, 7, 1, 10)],
    ['White Rice', facts(160, 80, 7, 0.5, 0)],
    ['Hard Candy', facts(60, 98, 0, 0, 70)],
    // The sugar alone holds more than this.
    ['Bubble Gum', facts(100, 90, 0, 0, 75)],
  ])('still doubts %s', (name, stated) => expect(settlePer100(stated, { name }).calories).toBeNull());
});
