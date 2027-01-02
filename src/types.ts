export interface User {
  id: number;
  email: string;
  firstName: string;
  emailVerified: boolean;
  heightInches: number;
  currentWeightLbs: number;
  targetWaistInches: number | null;
  targetCalories: number;
  targetCarbsG: number;
  targetProteinG: number;
  targetFatG: number;
  workoutTargetCalories: number;
  workoutTargetCarbsG: number;
  workoutTargetProteinG: number;
  workoutTargetFatG: number;
}

export interface FoodMeasure {
  label: string;
  gramWeight: number;
}

export interface Food {
  id: number;
  user_id: number | null;
  name: string;
  brand: string | null;
  barcode: string | null;
  serving_size: number;
  serving_unit: string;
  calories: number;
  carbs_g: number;
  protein_g: number;
  fat_g: number;
  fiber_g: number;
  sugar_g: number;
  source: string;
  source_id: string | null;
  measures: string | null;
  // Comma-separated nutrition columns whose 0 stands for a number nobody knows.
  not_known?: string | null;
  // When a food service gave these numbers. Missing on foods saved before Fareloch recorded it.
  fetched_at?: string | null;
}

// A new Food's numbers. null: the label does not give it.
export type NewFood = Partial<Omit<Food, 'calories' | 'carbs_g' | 'protein_g' | 'fat_g'>> & {
  [Field in 'calories' | 'carbs_g' | 'protein_g' | 'fat_g']?: number | null;
};

// A product we can name but whose numbers the user has to read off the label.
export interface UnknownProduct {
  name: string;
  brand: string | null;
  barcode: string | null;
  servingSize?: number;
  servingUnit?: string;
}

export interface ExternalFood {
  name: string;
  brand: string | null;
  barcode: string | null;
  servingSize: number;
  servingUnit: string;
  // null: nobody knows this number.
  calories: number | null;
  carbsG: number | null;
  proteinG: number | null;
  fatG: number | null;
  fiberG: number | null;
  sugarG: number | null;
  source: string;
  sourceId: string | null;
  measures?: FoodMeasure[];
  checked?: 'label' | 'sources' | null;
}

export interface MealLog {
  id: number;
  user_id: number;
  date: string;
  meal_type: MealType;
  food_id: number | null;
  recipe_id: number | null;
  servings: number;
  calories: number;
  carbs_g: number;
  protein_g: number;
  fat_g: number;
  note: string | null;
  food_name: string | null;
  food_brand: string | null;
  serving_size: number | null;
  serving_unit: string | null;
  unit_label: string | null;
  unit_scale: number | null;
  created_at: string | null;
  recipe_name: string | null;
}

export type MealType = 'breakfast' | 'lunch' | 'dinner' | 'snack';

export interface Recipe {
  id: number;
  user_id: number;
  name: string;
  created_at?: string | null;
  total_servings: number;
  serving_unit: string;
  manual_calories: number | null;
  manual_carbs_g: number | null;
  manual_protein_g: number | null;
  manual_fat_g: number | null;
  ingredientCount: number;
  // True when an ingredient's missing number counts as 0 in perServing. Older servers and saved lists leave it out.
  ingredientsNotKnown?: boolean;
  perServing: {
    calories: number;
    carbsG: number;
    proteinG: number;
    fatG: number;
  };
}

export interface RecipeIngredient {
  id: number;
  food_id: number;
  servings: number;
  qty: number | null;
  unit_label: string | null;
  name: string;
  brand: string | null;
  serving_size: number;
  serving_unit: string;
  calories: number;
  carbs_g: number;
  protein_g: number;
  fat_g: number;
  measures: string | null;
  not_known?: string | null;
}

export type { WeightLog, WeightLogInput } from '../server/src/weight-measurement';
