import type { UnknownProduct } from './types';

// The product has a name but no source knows its numbers. It is never saved or logged as 0 kcal.
export class NutritionNotKnownError extends Error {
  constructor(readonly product: UnknownProduct) {
    super('We found the product but not its nutrition');
  }
}

export class FoodNotSavedError extends Error {
  constructor(name: string) {
    super(`We found ${name} but could not save it. Check your connection and scan again.`);
  }
}
