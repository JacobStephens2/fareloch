import { findVisibleFoodId } from '../food-storage.js';
import { rejectWrite, trackingWrite } from '../middleware/tracking-write.js';
import { Router, Request, Response } from 'express';
import { getDb } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { listRecipes, getRecipeDetail, createRecipe, updateRecipe, copyRecipe, deleteRecipe } from '../signed-in-recipe.js';

const router = Router();

function checkIngredients(req: Request) {
  if (req.apiToken && req.body.ingredients?.some((item: { foodId: number }) =>
    !findVisibleFoodId(getDb(), item.foodId, req.user!.userId))) {
    rejectWrite(404, 'Ingredient food not found.');
  }
}

// Get all recipes for user
router.get('/', requireAuth, (req: Request, res: Response) => {
  const userId = req.user!.userId;
  res.json({ recipes: listRecipes(getDb(), userId), userId });
});

// Get single recipe with ingredients
router.get('/:id', requireAuth, (req: Request<{ id: string }>, res: Response) => {
  const detail = getRecipeDetail(getDb(), req.user!.userId, req.params.id);
  if (!detail) {
    res.status(404).json({ error: 'Recipe not found' });
    return;
  }

  res.json(detail);
});

// Create recipe
router.post('/', requireAuth, trackingWrite('createRecipe', 'Failed to create recipe', req => {
  const { name } = req.body;
  if (!name) {
    rejectWrite(400, 'Name is required');
  }

  checkIngredients(req);
  const { summary, ...recipe } = createRecipe(getDb(), req.user!.userId, req.body, req.query.includeSummary === 'true');
  return { recipe, summary };
}));

// Update recipe
router.put('/:id', requireAuth, trackingWrite('editRecipe', 'Failed to update recipe', req => {
  checkIngredients(req);
  const saved = updateRecipe(getDb(), req.user!.userId, req.params.id, req.body, req.query.includeSummary === 'true');
  if (!saved.saved) {
    rejectWrite(404, 'Recipe not found');
  }

  return { success: true, summary: saved.summary };
}));

// Copy recipe
router.post('/:id/copy', requireAuth, trackingWrite('duplicateRecipe', 'Failed to copy recipe', req => {
  const saved = copyRecipe(getDb(), req.user!.userId, req.params.id, req.query.includeSummary === 'true');
  if (!saved) {
    rejectWrite(404, 'Recipe not found');
  }

  const { summary, ...recipe } = saved;
  return { recipe, summary };
}));

// Delete recipe
router.delete('/:id', requireAuth, trackingWrite('deleteRecipe', 'Failed to delete recipe', req => {
  const userId = req.user!.userId;
  if (!deleteRecipe(getDb(), userId, req.params.id)) {
    rejectWrite(404, 'Recipe not found');
  }
  return { success: true, userId: req.query.includeSummary === 'true' ? userId : undefined };
}));

export default router;
