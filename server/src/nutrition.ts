// Nutrition: every nutrition calculation shared by the server, guest mode and
// the views. Pure and import-free so the client can import it across the repo
// (see docs/adr/0001-shared-nutrition-module-in-server-src.md).

export interface Macros {
  calories: number;
  carbsG: number;
  proteinG: number;
  fatG: number;
}

export function mealPulseStatus(mealMacros: Macros, targetMealMacros: Macros): 'on-track' | 'partial' | 'low' | '' {
  if (mealMacros.calories === 0 && mealMacros.carbsG === 0 && mealMacros.proteinG === 0 && mealMacros.fatG === 0) return '';
  if (mealMacros.calories >= 0.85 * targetMealMacros.calories && mealMacros.proteinG >= 0.85 * targetMealMacros.proteinG) {
    return 'on-track';
  }
  if (mealMacros.calories >= 0.5 * targetMealMacros.calories || mealMacros.proteinG >= 0.5 * targetMealMacros.proteinG) {
    return 'partial';
  }
  return 'low';
}

// A row with snake_case macro columns: food, ingredient join, meal log.
export interface MacroRow {
  calories?: number | null;
  carbs_g?: number | null;
  protein_g?: number | null;
  fat_g?: number | null;
}

export interface RecipeRow {
  total_servings: number | null;
  manual_calories: number | null;
  manual_carbs_g: number | null;
  manual_protein_g: number | null;
  manual_fat_g: number | null;
}

export interface IngredientRow {
  food: MacroRow;
  servings: number;
}

export type RoundingPolicy = 'stored' | 'display';

// Null or missing columns count as 0.
export function macrosOf(row: MacroRow): Macros {
  return {
    calories: row.calories ?? 0,
    carbsG: row.carbs_g ?? 0,
    proteinG: row.protein_g ?? 0,
    fatG: row.fat_g ?? 0,
  };
}

// Unrounded.
export function scaleMacros(m: Macros, factor: number): Macros {
  return {
    calories: m.calories * factor,
    carbsG: m.carbsG * factor,
    proteinG: m.proteinG * factor,
    fatG: m.fatG * factor,
  };
}

// Manual macros win when manual_calories is set (blank grams count as 0);
// otherwise each ingredient row's macros times its own servings, summed.
// A falsy total_servings counts as 1. Unrounded.
export function recipePerServing(recipe: RecipeRow, ingredients: IngredientRow[]): Macros {
  const totalServings = recipe.total_servings || 1;
  const total = recipe.manual_calories != null
    ? {
        calories: recipe.manual_calories,
        carbsG: recipe.manual_carbs_g ?? 0,
        proteinG: recipe.manual_protein_g ?? 0,
        fatG: recipe.manual_fat_g ?? 0,
      }
    : ingredients.reduce(
        (sum, ing) => addMacros(sum, scaleMacros(macrosOf(ing.food), ing.servings)),
        { calories: 0, carbsG: 0, proteinG: 0, fatG: 0 },
      );
  return {
    calories: total.calories / totalServings,
    carbsG: total.carbsG / totalServings,
    proteinG: total.proteinG / totalServings,
    fatG: total.fatG / totalServings,
  };
}

function addMacros(a: Macros, b: Macros): Macros {
  return {
    calories: a.calories + b.calories,
    carbsG: a.carbsG + b.carbsG,
    proteinG: a.proteinG + b.proteinG,
    fatG: a.fatG + b.fatG,
  };
}

const toTenth = (n: number) => Math.round(n * 10) / 10;

// 'stored': every field to 0.1 (meal_logs). 'display': whole kcal, grams to 0.1.
export function roundMacros(m: Macros, policy: RoundingPolicy): Macros {
  return {
    calories: policy === 'display' ? Math.round(m.calories) : toTenth(m.calories),
    carbsG: toTenth(m.carbsG),
    proteinG: toTenth(m.proteinG),
    fatG: toTenth(m.fatG),
  };
}

// Preview what the meal log will sum after each entry is rounded for storage.
// An empty numeric input reads as NaN until the user fills the required field.
export function storedMealTotal(items: readonly Macros[]): Macros {
  return items.reduce((sum, item) => addMacros(sum, roundMacros({
    calories: item.calories || 0, carbsG: item.carbsG || 0,
    proteinG: item.proteinG || 0, fatG: item.fatG || 0,
  }, 'stored')), { calories: 0, carbsG: 0, proteinG: 0, fatG: 0 });
}

// How many default servings one household measure is. A falsy serving size counts as 1.
export function unitScale(gramWeight: number, servingSize: number): number {
  return gramWeight / (servingSize || 1);
}

export function caloriesFromMacros(carbsG: number, proteinG: number, fatG: number): number {
  return Math.round(macroEnergy(carbsG, proteinG, fatG));
}

function macroEnergy(carbsG: number, proteinG: number, fatG: number): number {
  return carbsG * 4 + proteinG * 4 + fatG * 9;
}

// Provider or label numbers for one quantity. null means nobody has told us, which is not the same as 0.
export interface NutritionFacts {
  calories: number | null;
  carbsG: number | null;
  proteinG: number | null;
  fatG: number | null;
  fiberG: number | null;
  sugarG: number | null;
}

const UNKNOWN_FACTS: NutritionFacts = {
  calories: null, carbsG: null, proteinG: null, fatG: null, fiberG: null, sugarG: null,
};

export function scaleFacts(facts: NutritionFacts, factor: number): NutritionFacts {
  const scale = (value: number | null) => (value === null ? null : value * factor);
  return {
    calories: scale(facts.calories), carbsG: scale(facts.carbsG), proteinG: scale(facts.proteinG),
    fatG: scale(facts.fatG), fiberG: scale(facts.fiberG), sugarG: scale(facts.sugarG),
  };
}

// 'stored' and 'display' as in roundMacros. Unknown stays unknown.
export function roundFacts(facts: NutritionFacts, policy: RoundingPolicy): NutritionFacts {
  const tenth = (value: number | null) => (value === null ? null : toTenth(value));
  return {
    calories: facts.calories === null ? null : policy === 'display' ? Math.round(facts.calories) : toTenth(facts.calories),
    carbsG: tenth(facts.carbsG), proteinG: tenth(facts.proteinG), fatG: tenth(facts.fatG),
    fiberG: tenth(facts.fiberG), sugarG: tenth(facts.sugarG),
  };
}

export function hasAllMacros(facts: NutritionFacts): boolean {
  return facts.calories !== null && facts.carbsG !== null && facts.proteinG !== null && facts.fatG !== null;
}

// A saved serving in grams or millilitres, under any unit name the food services use. Null when it has no weight.
export function servingGrams(size: number, unit: string): number | null {
  if (!(size > 0)) return null;
  const name = unit.trim().toLowerCase();
  if (['g', 'gm', 'grm', 'gram', 'grams', 'ml', 'mlt', 'milliliter', 'millilitre'].includes(name)) return size;
  return ['oz', 'onz'].includes(name) ? size * 28.3495 : null;
}

// Whether 0 kcal per 100 g cannot be true. A label may round a trace to 0, and sugar alcohols or fibre can be
// nearly all of the carbs, but protein, fat, sugar and alcohol always hold energy.
export function isFalseZero({ calories, carbsG, proteinG, fatG, sugarG }: Omit<NutritionFacts, 'fiberG'>, alcoholG = 0): boolean {
  if (calories !== 0) return false;
  const certain = macroEnergy(sugarG ?? 0, proteinG ?? 0, fatG ?? 0) + alcoholG * 7;
  const most = macroEnergy(Math.max(carbsG ?? 0, sugarG ?? 0), proteinG ?? 0, fatG ?? 0) + alcoholG * 7;
  return most > 25 && certain > 0.05 * most;
}

const plainWords = (name: string) => name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f'\u2019]/g, '');

const SWEETENER = /\b(stevia|sucralose|saccharin|aspartame|erythritol|splenda|truvia|sweetn low|sweet n low|monk ?fruit|(zero|no|0) calorie sweetener|calorie free sweetener)\b/;
// Every word of a coffee, tea, salt or sweetener has to be one of these, so "Salt and vinegar chips" is none of them.
const PLAIN_COFFEE = /^(black|brewed|plain|zero|cold brew|hot|drip|regular|decaf|decaffeinated|americano|espresso|coffee|beverages?|\s)+$/;
const PLAIN_TEA = /^(black|green|white|oolong|herbal|chamomile|peppermint|mint|earl gr[ea]y|english breakfast|jasmine|rooibos|plain|brewed|hot|decaf|decaffeinated|teas?|beverages?|\s)+$/;
const PLAIN_SALT = /^(sea|table|kosher|himalayan|pink|iodized|plain|fine|coarse|rock|natural|salt|\s)+$/;
const PLAIN_SWEETENER = /^(stevia|sucralose|saccharin|aspartame|erythritol|splenda|truvia|sweetn low|sweet n low|monk ?fruit|sweeteners?|zero|no|0|calories?|free|packets?|liquid|drops|leaf|extract|powder(ed)?|granulated|organic|pure|natural|\s)+$/;
const NOT_PLAIN_WATER = /\b(in|with|and|coconut|tonic|vitamin|protein|maple|birch|rice|barley|cactus|aloe|sugar|honey|sweetened|juice|lemonade|fruit|flavou?red|milk|added|hard|spiked|alcohol|alcoholic|ham|chicken|tuna|salmon|sardines|fish)\b/;
const DIET_SODA = /\b(sodas?|cola|coke|pepsi|sprite|fanta|dr\.? pepper|mountain dew|mtn dew|ginger ale|root beer|7 ?up|tonic)\b/;
const SODA_AS_FLAVOUR = /\b(floats?|cake|candy|candies|gum|syrup|mix|bread|chicken|ice cream|sauce|rum|vodka|whiske?y)\b/;

// Whether a name is one of the few things that truly hold nothing: water, black coffee, plain tea, diet soda, salt
// and calorie-free sweeteners. Four zeros on any other food mean nobody filled its numbers in.
export function isZeroFood(name: string): boolean {
  const text = plainWords(name);
  // Amounts and packaging say nothing about the food.
  const bare = text.replace(/\b\d+([.,]\d+)? ?(fl ?oz|oz|ml|cl|l|liters?|litres?|g|ct|pk|packs?)\b/g, ' ')
    .replace(/\b(bottles?|bottled|cans?|canned|tap|drinking|generic)\b/g, ' ')
    .replace(/\b(zero|no) sugar\b|\bsugar[ -]free\b|\bunsweetened\b/g, ' zero ');
  const words = bare.replace(/[^a-z0-9 ]+/g, ' ').trim();
  if (/\b(coffee|espresso|americano|cold brew)\b/.test(words)) return PLAIN_COFFEE.test(words);
  // Iced tea is sweet unless it says otherwise.
  if (/\bteas?\b/.test(words)) return PLAIN_TEA.test(/\bzero\b/.test(words) ? words.replace(/\b(iced|zero)\b/g, ' ') : words);
  if (PLAIN_SALT.test(words)) return /\bsalt\b/.test(words);
  if (SWEETENER.test(words)) return PLAIN_SWEETENER.test(words);
  if (/\b(diet|zero)\b/.test(words) && DIET_SODA.test(words)) return !SODA_AS_FLAVOUR.test(words);
  if (NOT_PLAIN_WATER.test(words)) return false;
  // Water has to be what a part of the name ends in: "Dasani purified water", not "Water crackers".
  return bare.split(/[^a-z0-9 ]+/).some(part => /\b(waters?|seltzer|club soda)$/.test(part.trim()));
}

// Labels need not state sugar alcohols, which hold about half the energy of other carbs or none. They explain
// calories below the macros in sweets named for them.
function isNamedForSugarAlcohols(name: string): boolean {
  return /\b(gums?|sugar ?free|sugarless|no sugar added|zero sugar|keto)\b/.test(plainWords(name).replace(/-/g, ' '));
}

// Gum and mints often have no such name, but are nearly all carbs and list no sugar.
function looksLikeSugarAlcohols({ carbsG, proteinG, fatG, sugarG }: NutritionFacts): boolean {
  return sugarG !== null && sugarG <= 1 && (carbsG ?? 0) >= 50 && (proteinG ?? 0) <= 2 && (fatG ?? 0) <= 2;
}

// Settles one source's numbers per 100 g or 100 ml. Missing energy, or a 0 that cannot be true, is worked out
// from the macros when all three are known. A record that cannot be true becomes wholly unknown.
export function settlePer100(facts: NutritionFacts, { name = '', liquid = false, alcoholG = 0, polyolsG = 0, checkEnergy = true }: {
  name?: string;
  liquid?: boolean;
  alcoholG?: number;
  polyolsG?: number;
  checkEnergy?: boolean;
} = {}): NutritionFacts {
  const { calories, carbsG, proteinG, fatG, fiberG, sugarG } = facts;
  const grams = [carbsG, proteinG, fatG].filter(value => value !== null);
  // A dense syrup holds more than 100 g in 100 ml.
  const mostGrams = liquid ? 145 : 105;
  if ([calories, carbsG, proteinG, fatG, fiberG, sugarG].some(value => value !== null && value < 0) || (calories ?? 0) > 902 ||
    grams.reduce((sum, value) => sum + value, 0) > mostGrams) return UNKNOWN_FACTS;

  const settled = { ...facts, sugarG: sugarG !== null && carbsG !== null && sugarG > carbsG * 1.05 + 1 ? null : sugarG };
  if (carbsG === null || proteinG === null || fatG === null) {
    // A lone 0 kcal is how an empty record looks, so it is not evidence of a calorie-free food.
    return calories === 0 ? { ...settled, calories: null } : settled;
  }

  if (calories === 0 && !isFalseZero(settled, alcoholG)) return settled;
  if (!calories) {
    return { ...settled, calories: macroEnergy(Math.max(0, carbsG - polyolsG), proteinG, fatG) + alcoholG * 7 };
  }
  if (!checkEnergy) return settled;

  // Fibre and sugar alcohols count for anything from 0 to 4 kcal a gram.
  const most = macroEnergy(carbsG, proteinG, fatG) + alcoholG * 7;
  const least = most - 4 * Math.min(fiberG ?? 0, carbsG) - 4 * Math.min(polyolsG, carbsG);
  const gap = Math.max(least - calories, calories - most, 0);
  if (gap <= 25 || gap <= 0.2 * Math.max(calories, most)) return settled;
  const certain = macroEnergy(settled.sugarG ?? 0, proteinG, fatG);
  if (calories < least && calories >= 0.8 * certain) {
    if (isNamedForSugarAlcohols(name)) return settled;
    // Checked against labels, calories this low were right 3 times and wrong 119 when only the numbers suggested sugar alcohols.
    if (looksLikeSugarAlcohols(settled)) return calories < 1.5 * carbsG ? { ...settled, calories: null } : settled;
  }
  // Drinks often list no alcohol, so energy above the macros can be real unless it looks like kilojoules.
  const ratio = calories / most;
  const looksLikeKilojoules = most > 25 && ratio > 3.7 && ratio < 4.7;
  if (liquid && calories > most && calories - most <= 330 && !looksLikeKilojoules) return settled;
  return UNKNOWN_FACTS;
}

export type NutritionPhase = 'lean-gain' | 'maintenance' | 'mini-cut';

export function phaseTargetPresets(weightLbs: number | null, phase: NutritionPhase): { rest: Macros; workout: Macros } {
  const weight = weightLbs != null && Number.isFinite(weightLbs) && weightLbs > 0 ? weightLbs : 160;
  const formula = {
    'lean-gain': { caloriesPerLb: 16.25, proteinPerLb: 1, fatPerLb: 0.5, workoutCalories: 300 },
    maintenance: { caloriesPerLb: 15, proteinPerLb: 0.97, fatPerLb: 0.48, workoutCalories: 300 },
    'mini-cut': { caloriesPerLb: 13.1, proteinPerLb: 1.06, fatPerLb: 0.42, workoutCalories: 250 },
  }[phase];
  const proteinG = Math.round(weight * formula.proteinPerLb);
  const fatG = Math.round(weight * formula.fatPerLb);
  const restCalories = weight * formula.caloriesPerLb;
  const targets = (calories: number): Macros => {
    // Round grams first, then derive kcal so the saved fields agree exactly.
    const carbsG = Math.round((calories - proteinG * 4 - fatG * 9) / 4);
    return { calories: caloriesFromMacros(carbsG, proteinG, fatG), carbsG, proteinG, fatG };
  };
  return { rest: targets(restCalories), workout: targets(restCalories + formula.workoutCalories) };
}

interface TargetProfile {
  targetCalories: number | null;
  targetCarbsG: number | null;
  targetProteinG: number | null;
  targetFatG: number | null;
  workoutTargetCalories: number | null;
  workoutTargetCarbsG: number | null;
  workoutTargetProteinG: number | null;
  workoutTargetFatG: number | null;
}

export function dashboardTargets(user: TargetProfile | null, workout: boolean): Macros {
  if (workout && user) {
    return {
      calories: user.workoutTargetCalories || user.targetCalories || 2890,
      carbsG: user.workoutTargetCarbsG || user.targetCarbsG || 380,
      proteinG: user.workoutTargetProteinG || user.targetProteinG || 170,
      fatG: user.workoutTargetFatG || user.targetFatG || 80,
    };
  }
  return {
    calories: user?.targetCalories || 2590,
    carbsG: user?.targetCarbsG || 340,
    proteinG: user?.targetProteinG || 150,
    fatG: user?.targetFatG || 70,
  };
}

export function mealTargets(daily: Macros): Macros {
  return {
    calories: daily.calories / 4, carbsG: Math.round(daily.carbsG / 4),
    proteinG: daily.proteinG / 4, fatG: Math.round(daily.fatG / 4),
  };
}

export function totalMacros(rows: readonly MacroRow[]): Macros {
  return rows.reduce<Macros>((total, row) => addMacros(total, macrosOf(row)),
    { calories: 0, carbsG: 0, proteinG: 0, fatG: 0 });
}

// Divide before applying the household measure so ties round as in the meal editor.
export function loggedUnitMacros(row: MacroRow & { servings: number; unit_scale?: number | null }): Macros {
  const m = macrosOf(row);
  if (!row.servings) return m;
  const scale = row.unit_scale || 1;
  return {
    calories: m.calories / row.servings * scale,
    carbsG: m.carbsG / row.servings * scale,
    proteinG: m.proteinG / row.servings * scale,
    fatG: m.fatG / row.servings * scale,
  };
}
