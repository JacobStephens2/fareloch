import { findVisibleFoodId } from '../food-storage.js';
import { getRecipeDetail } from '../signed-in-recipe.js';
import { rejectWrite, trackingWrite } from '../middleware/tracking-write.js';
import { Router, Request, Response } from 'express';
import { getDb } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { copyMeals, editMeal, logMeal, mealCsvRows, mealsForDate, mealTotals, quickAddMeal, removeMeal } from '../meal-log.js';

const router = Router();

// Get meals for a date
router.get<{ date: string }>('/:date', requireAuth, (req, res) => {
  const meals = mealsForDate(getDb(), req.user!.userId, req.params.date);
  res.json({ meals });
});

// Get daily totals for a date range
router.get<{ startDate: string; endDate: string }>('/totals/:startDate/:endDate', requireAuth, (req, res) => {
  const totals = mealTotals(getDb(), req.user!.userId, req.params.startDate, req.params.endDate);
  res.json({ totals });
});

// Log a meal
router.post('/', requireAuth, trackingWrite('logMeal', 'Failed to log meal', req => {
  const db = getDb();
  const { date, mealType, foodId, recipeId, calories } = req.body;

  if (!date || !mealType) {
    rejectWrite(400, 'Date and meal type are required');
  }
  if (!foodId && !recipeId && calories === undefined) {
    rejectWrite(400, 'A food, recipe, or manual macros are required');
  }

  if (req.apiToken) {
    if (foodId && recipeId) rejectWrite(400, 'Choose one food or recipe.');
    if (foodId && !findVisibleFoodId(db, foodId, req.user!.userId)) rejectWrite(404, 'Food not found.');
    if (recipeId && !getRecipeDetail(db, req.user!.userId, recipeId)) rejectWrite(404, 'Recipe not found.');
  }
  const meal = logMeal(db, req.user!.userId, req.body);
  return { meal };
}));

// Update a meal log
router.put('/:id', requireAuth, trackingWrite('editMeal', 'Failed to update meal', req => {
  const meal = editMeal(getDb(), req.user!.userId, req.params.id, req.body);
  if (meal === null) {
    rejectWrite(404, 'Meal log not found');
  }
  return { meal };
}, 'Update meal error:'));

// Delete a meal log
router.delete('/:id', requireAuth, trackingWrite('deleteMeal', 'Failed to delete meal', req => {
  if (!removeMeal(getDb(), req.user!.userId, req.params.id)) {
    rejectWrite(404, 'Meal log not found');
  }
  return { success: true };
}));

// Quick log (manual entry without food reference)
router.post('/quick', requireAuth, trackingWrite('quickAdd', 'Failed to log meal', req => {
  const db = getDb();
  const { date, mealType } = req.body;
  if (!date || !mealType) {
    rejectWrite(400, 'Date and meal type are required');
  }

  const meal = quickAddMeal(db, req.user!.userId, req.body);
  return { meal };
}));

// Export meals as CSV
router.get('/export/csv', requireAuth, (req: Request, res: Response) => {
  const meals = mealCsvRows(getDb(), req.user!.userId);

  const header = 'Date,Meal,Food,Brand,Servings,Calories,Carbs(g),Protein(g),Fat(g),Note';
  const rows = meals.map(m => {
    const name = m.food_name || m.recipe_name || m.note || 'Quick entry';
    const esc = (s: string | null) => s ? `"${s.replace(/"/g, '""')}"` : '';
    return `${m.date},${m.meal_type},${esc(name)},${esc(m.food_brand)},${m.servings},${m.calories},${m.carbs_g},${m.protein_g},${m.fat_g},${esc(m.note)}`;
  });

  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename=fareloch-meals.csv');
  res.send([header, ...rows].join('\n'));
});

// Copy all meals from one date to another
router.post('/copy', requireAuth, trackingWrite('copyDay', 'Failed to copy meals', req => {
  const db = getDb();
  const { fromDate, toDate } = req.body;
  if (!fromDate || !toDate) {
    rejectWrite(400, 'fromDate and toDate are required');
  }

  const copied = copyMeals(db, req.user!.userId, fromDate, toDate);
  if (copied === null) {
    rejectWrite(404, 'No meals found on that date');
  }

  return { copied };
}));

export default router;
