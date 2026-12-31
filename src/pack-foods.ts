import type { PackFood } from './food-pack';
import type { ExternalFood } from './types';
import { roundFacts, scaleFacts } from '../server/src/nutrition';

// A pack food in the shape every other found food has: numbers for one serving, ready to be saved.
export function packFoodToExternal(food: PackFood): ExternalFood {
  const servingSize = food.servingSize || 100;
  const measures = food.servingSize && food.servingLabel
    ? [{ label: food.servingLabel, gramWeight: food.servingSize }, ...food.measures.filter(measure => measure.label !== food.servingLabel)]
    : food.measures;
  return {
    name: food.name,
    brand: food.brand,
    barcode: food.code,
    servingSize,
    servingUnit: food.servingUnit,
    ...roundFacts(scaleFacts(food.per100, servingSize / 100), 'display'),
    source: food.source,
    sourceId: food.sourceId,
    checked: food.checked,
    ...(measures.length ? { measures } : {}),
  };
}

const words = (text: string) => text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f'\u2019]/g, '').match(/[a-z0-9]+/g) ?? [];

// Good enough to leave the online services alone: one of the first foods has every word typed, and its calories.
export function hasGoodMatch(query: string, foods: ExternalFood[]): boolean {
  const typed = words(query);
  return typed.length > 0 && foods.slice(0, 5).some(food => {
    if (food.calories === null) return false;
    const named = words(`${food.name} ${food.brand ?? ''}`);
    return typed.every(word => named.some(part => part.startsWith(word) || `${part}s` === word || `${part}es` === word));
  });
}

export function sameBarcode(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const plain = (code: string) => code.trim().replace(/^0+/, '');
  return plain(a) !== '' && plain(a) === plain(b);
}

type FoundFood = { source: string; sourceId: string | null; barcode: string | null };

export function sameProduct(a: FoundFood, b: FoundFood): boolean {
  return sameBarcode(a.barcode, b.barcode) || (a.sourceId !== null && a.source === b.source && a.sourceId === b.sourceId);
}
