import { Router, Request, Response } from 'express';
import { getDb } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { listRecipes, getRecipeDetail, createRecipe, updateRecipe, copyRecipe, deleteRecipe } from '../signed-in-recipe.js';

const router = Router();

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
router.post('/', requireAuth, (req: Request, res: Response) => {
  try {
    const { name } = req.body;
    if (!name) {
      res.status(400).json({ error: 'Name is required' });
      return;
    }

    const { summary, ...recipe } = createRecipe(getDb(), req.user!.userId, req.body, req.query.includeSummary === 'true');
    res.json({ recipe, summary });
  } catch (e) {
    console.error('Create recipe error:', e);
    res.status(500).json({ error: 'Failed to create recipe' });
  }
});

// Update recipe
router.put('/:id', requireAuth, (req: Request<{ id: string }>, res: Response) => {
  try {
    const saved = updateRecipe(getDb(), req.user!.userId, req.params.id, req.body, req.query.includeSummary === 'true');
    if (!saved.saved) {
      res.status(404).json({ error: 'Recipe not found' });
      return;
    }

    res.json({ success: true, summary: saved.summary });
  } catch (e) {
    console.error('Update recipe error:', e);
    res.status(500).json({ error: 'Failed to update recipe' });
  }
});

// Copy recipe
router.post('/:id/copy', requireAuth, (req: Request<{ id: string }>, res: Response) => {
  try {
    const saved = copyRecipe(getDb(), req.user!.userId, req.params.id, req.query.includeSummary === 'true');
    if (!saved) {
      res.status(404).json({ error: 'Recipe not found' });
      return;
    }

    const { summary, ...recipe } = saved;
    res.json({ recipe, summary });
  } catch (e) {
    console.error('Copy recipe error:', e);
    res.status(500).json({ error: 'Failed to copy recipe' });
  }
});

// Delete recipe
router.delete('/:id', requireAuth, (req: Request<{ id: string }>, res: Response) => {
  const userId = req.user!.userId;
  if (!deleteRecipe(getDb(), userId, req.params.id)) {
    res.status(404).json({ error: 'Recipe not found' });
    return;
  }
  res.json({ success: true, userId: req.query.includeSummary === 'true' ? userId : undefined });
});

export default router;
