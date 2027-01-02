import { validateInput } from '../agent-input.js';
import { Router } from 'express';
import { getDb } from '../db.js';
import { getVisibleFood, unknownMacros } from '../food-storage.js';
import { mealsForDate } from '../meal-log.js';
import { requireAuth, requirePreviewAuth } from '../middleware/auth.js';
import { rejectWrite, trackingWrite } from '../middleware/tracking-write.js';
import {
  caloriesFromMacros, dashboardTargets, macrosOf, mealPulseStatus, mealTargets, phaseTargetPresets,
  recipePerServing, roundMacros, scaleMacros, totalMacros, unitScale, type IngredientRow, type Macros,
} from '../nutrition.js';
import { readProfile, updateProfile } from '../profile.js';
import { resolveRecipeForMeal } from '../signed-in-recipe.js';
import { weightDateError } from '../weight-measurement.js';
import { readChecks } from './daily-checks.js';
import { isWorkoutDay } from './workout-days.js';

const router = Router();

router.get<{ date: string }>('/dashboard/:date', requireAuth, (req, res) => {
  const { date } = req.params;
  if (weightDateError(date, true)) {
    res.status(400).json({ error: 'Enter a valid calendar date.' });
    return;
  }
  const { userId } = req.user!;
  const workout = isWorkoutDay(userId, date);
  const targets = dashboardTargets(readProfile(getDb(), userId)!, workout);
  const meals = mealsForDate(getDb(), userId, date);
  const totals = totalMacros(meals);
  const remaining = {
    calories: targets.calories - totals.calories, carbsG: targets.carbsG - totals.carbsG,
    proteinG: targets.proteinG - totals.proteinG, fatG: targets.fatG - totals.fatG,
  };
  const perMeal = mealTargets(targets);
  const groups = ['breakfast', 'lunch', 'dinner', 'snack'].map(mealType => {
    const entries = meals.filter(meal => meal.meal_type === mealType);
    const subtotal = totalMacros(entries);
    return { mealType, entries, totals: roundMacros(subtotal, 'stored'),
      status: mealPulseStatus(subtotal, perMeal), proteinHit: subtotal.proteinG >= 0.85 * perMeal.proteinG };
  });
  res.json({ date, isWorkoutDay: workout, ...readChecks(userId, date), targets, perMeal,
    totals: roundMacros(totals, 'stored'), remaining: roundMacros(remaining, 'stored'), groups });
});

const phases = ['lean-gain', 'maintenance', 'mini-cut'] as const;

router.get('/phase-presets', requireAuth, (req, res) => {
  const weight = readProfile(getDb(), req.user!.userId)!.currentWeightLbs;
  res.json({ presets: phases.map(phase => ({ phase, ...phaseTargetPresets(weight, phase) })) });
});

router.put('/phase-presets/:phase', requireAuth, trackingWrite('applyPreset', 'Failed to save phase targets', req => {
  const phase = phases.find(value => value === req.params.phase);
  if (!phase) rejectWrite(400, 'Unknown phase preset.');
  const db = getDb();
  const { userId } = req.user!;
  const weight = readProfile(db, userId)!.currentWeightLbs;
  const { rest, workout } = phaseTargetPresets(weight, phase);
  const saved = updateProfile(db, userId, {
    targetCalories: rest.calories, targetCarbsG: rest.carbsG,
    targetProteinG: rest.proteinG, targetFatG: rest.fatG,
    workoutTargetCalories: workout.calories, workoutTargetCarbsG: workout.carbsG,
    workoutTargetProteinG: workout.proteinG, workoutTargetFatG: workout.fatG,
  });
  if (saved.kind !== 'updated') rejectWrite(500, 'Could not apply preset.');
  return { user: saved.profile };
}));

function positive(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0;
}

// Preview either a saved item or an unsaved recipe / manual entry. No rows are created.
router.post('/nutrition/preview', requirePreviewAuth, (req, res) => {
  const error = validateInput('previewNutrition', req.body);
  if (error) {
    res.status(400).json({ error });
    return;
  }
  const { foodId, recipeId, quantity = 1, measure, ingredients, totalServings = 1,
    calories, carbsG = 0, proteinG = 0, fatG = 0 } = req.body ?? {};
  const { userId } = req.user!;
  const db = getDb();
  const invalid = () => res.status(400).json({ error: 'Invalid nutrition preview.' });
  const missing = () => res.status(404).json({ error: 'Food or recipe not found.' });
  if (!positive(quantity) || !positive(totalServings) || (measure != null && foodId == null) ||
      [foodId, recipeId, ingredients].filter(v => v != null).length > 1 ||
      [calories ?? 0, carbsG, proteinG, fatG].some(n => !Number.isFinite(n) || n < 0)) {
    invalid();
    return;
  }
  let perServing: Macros;
  // Macros that are 0 here only because a food's own number is not known.
  const notKnown = new Set<keyof Macros>();
  let scale = 1;
  if (foodId != null) {
    const food = Number.isSafeInteger(foodId) && getVisibleFood(db, userId, foodId);
    if (!food) { missing(); return; }
    if (measure != null) {
      let options;
      try { options = JSON.parse(food.measures ?? '[]'); } catch { options = []; }
      const selected = Array.isArray(options) && options.find(item => item?.label === measure);
      if (!selected || !positive(selected.gramWeight)) { invalid(); return; }
      scale = unitScale(selected.gramWeight, food.serving_size);
    }
    perServing = macrosOf(food);
    unknownMacros(food).forEach(macro => notKnown.add(macro));
  } else if (recipeId != null) {
    const recipe = Number.isSafeInteger(recipeId) && resolveRecipeForMeal(db, userId, recipeId);
    if (!recipe || !recipe.perServing) { missing(); return; }
    perServing = recipe.perServing;
    recipe.notKnown.forEach(macro => notKnown.add(macro));
  } else {
    const rows: IngredientRow[] = [];
    if (ingredients != null) {
      if (!Array.isArray(ingredients)) { invalid(); return; }
      for (const entry of ingredients) {
        if (!Number.isSafeInteger(entry?.foodId) || !positive(entry.servings ?? 1)) { invalid(); return; }
        const food = getVisibleFood(db, userId, entry.foodId);
        if (!food) { missing(); return; }
        rows.push({ food, servings: entry.servings ?? 1 });
        if (calories == null) unknownMacros(food).forEach(macro => notKnown.add(macro));
      }
    } else if (!['calories', 'carbsG', 'proteinG', 'fatG'].some(key => req.body?.[key] != null)) {
      invalid();
      return;
    }
    perServing = recipePerServing({
      total_servings: totalServings,
      manual_calories: calories ?? (ingredients == null ? caloriesFromMacros(carbsG, proteinG, fatG) : null),
      manual_carbs_g: carbsG, manual_protein_g: proteinG, manual_fat_g: fatG,
    }, rows);
  }
  const servings = scale * quantity;
  const total = scaleMacros(perServing, servings);
  const display = recipeId == null ? total : scaleMacros(roundMacros(perServing, 'display'), servings);
  res.json({ servings, unitScale: scale, unitLabel: measure ?? null, perServing: roundMacros(perServing, 'display'),
    display: roundMacros(display, 'display'), totals: roundMacros(total, 'stored'), notKnown: [...notKnown] });
});

export default router;
