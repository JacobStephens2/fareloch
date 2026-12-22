import { setToken } from '../api';
import { setGuestMode } from '../local-db';
import { setState } from '../state';
import type { Recipe } from '../types';

export function signInAs(id: number): void {
  setGuestMode(false);
  setToken(`account-${id}`);
  setState({ user: {
    id, email: `account-${id}@example.com`, firstName: 'Account', emailVerified: true,
    heightInches: 70, currentWeightLbs: 150, targetWaistInches: null,
    targetCalories: 2000, targetCarbsG: 250, targetProteinG: 100, targetFatG: 60,
    workoutTargetCalories: 2200, workoutTargetCarbsG: 270, workoutTargetProteinG: 110, workoutTargetFatG: 70,
  } });
}

export const recipeSummary = (id: number, userId: number, name: string): Recipe => ({
  id, user_id: userId, name, total_servings: 2, serving_unit: 'bowl',
  manual_calories: 560, manual_carbs_g: null, manual_protein_g: null, manual_fat_g: null,
  ingredientCount: 0, perServing: { calories: 280, carbsG: 0, proteinG: 0, fatG: 0 },
});
