import type { ExternalFood, Food } from './types';
import { isFalseZero, isZeroFood, scaleFacts, servingGrams } from '../server/src/nutrition';

export type MacroField = 'calories' | 'carbs_g' | 'protein_g' | 'fat_g';
type SavedNumbers = Pick<Food, MacroField> & Partial<Pick<Food, 'name' | 'not_known' | 'source' | 'fetched_at' | 'sugar_g' | 'serving_size' | 'serving_unit'>>;

const foodServices = ['openfoodfacts', 'usda', 'fatsecret'];

const macroNames = { calories: 'calories', carbs_g: 'carbs', protein_g: 'protein', fat_g: 'fat' } as const;
const macroFields = Object.keys(macroNames) as MacroField[];

export function holdsNothing(food: Pick<Food, MacroField>): boolean {
  return macroFields.every(field => !food[field]);
}

// Older rows from a food service stored 0 for every missing number. An all-zero one tells us nothing,
// and one with macros but 0 kcal may only lack its energy.
function isOldGap(food: SavedNumbers, field: MacroField): boolean {
  if (!foodServices.includes(food.source ?? '') || food.fetched_at || food.calories) return false;
  if (holdsNothing(food)) return !isZeroFood(food.name ?? '');
  if (field !== 'calories') return false;
  const grams = servingGrams(food.serving_size ?? 0, food.serving_unit ?? '') ?? 100;
  return isFalseZero(scaleFacts({
    calories: food.calories, carbsG: food.carbs_g, proteinG: food.protein_g, fatG: food.fat_g, fiberG: null, sugarG: food.sugar_g ?? null,
  }, 100 / grams));
}

export function isKnown(food: SavedNumbers, field: MacroField): boolean {
  return !food.not_known?.split(',').includes(field) && !isOldGap(food, field);
}

// Without its calories a food cannot be logged honestly.
export function hasKnownCalories(food: SavedNumbers): boolean {
  return isKnown(food, 'calories');
}

export function unknownMacros(food: SavedNumbers): MacroField[] {
  return macroFields.filter(field => !isKnown(food, field));
}

// Says which numbers are missing, and with `counted` what logging the food makes of them. Empty when all are known.
export function notKnownText(fields: MacroField[], counted = false): string {
  if (!fields.length) return '';
  const names = fields.map(field => macroNames[field]);
  const list = names.length === macroFields.length ? 'nutrition'
    : names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  const zero = counted ? `, counted as ${fields.includes('calories') ? '0' : '0 g'}` : '';
  return `${list.charAt(0).toUpperCase()}${list.slice(1)} not known${zero}`;
}

export const recipeNotKnownText = "Some ingredients' nutrition is not known, counted as 0";

export function externalNumbers(food: Food): Pick<ExternalFood, 'calories' | 'carbsG' | 'proteinG' | 'fatG' | 'fiberG' | 'sugarG'> {
  const unknown = food.not_known?.split(',') ?? [];
  const number = (field: MacroField | 'fiber_g' | 'sugar_g') => (unknown.includes(field) ? null : food[field]);
  return {
    calories: number('calories'), carbsG: number('carbs_g'), proteinG: number('protein_g'),
    fatG: number('fat_g'), fiberG: number('fiber_g'), sugarG: number('sugar_g'),
  };
}
