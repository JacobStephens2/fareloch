import { Router, Request, Response } from 'express';
import { getDb } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { listRecipes, getRecipeDetail, createRecipe, updateRecipe, copyRecipe, deleteRecipe } from '../signed-in-recipe.js';

const router = Router();

// Get all recipes for user
router.get('/', requireAuth, (req: Request, res: Response) => {
  res.json({ recipes: listRecipes(getDb(), req.user!.userId) });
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
    const db = getDb();
    const { name } = req.body;
    if (!name) {
      res.status(400).json({ error: 'Name is required' });
      return;
    }

    const recipe = createRecipe(db, req.user!.userId, req.body);
    res.json({ recipe });
  } catch (e) {
    console.error('Create recipe error:', e);
    res.status(500).json({ error: 'Failed to create recipe' });
  }
});

// Update recipe
router.put('/:id', requireAuth, (req: Request<{ id: string }>, res: Response) => {
  try {
    const db = getDb();
    const result = updateRecipe(db, req.user!.userId, req.params.id, req.body);
    if (!result.saved) {
      res.status(404).json({ error: 'Recipe not found' });
      return;
    }

    res.json({ success: true });
  } catch (e) {
    console.error('Update recipe error:', e);
    res.status(500).json({ error: 'Failed to update recipe' });
  }
});

// Copy recipe
router.post('/:id/copy', requireAuth, (req: Request<{ id: string }>, res: Response) => {
  try {
    const db = getDb();
    const recipe = copyRecipe(db, req.user!.userId, req.params.id);
    if (!recipe) {
      res.status(404).json({ error: 'Recipe not found' });
      return;
    }

    res.json({ recipe });
  } catch (e) {
    console.error('Copy recipe error:', e);
    res.status(500).json({ error: 'Failed to copy recipe' });
  }
});

// Delete recipe
router.delete('/:id', requireAuth, (req: Request<{ id: string }>, res: Response) => {
  if (!deleteRecipe(getDb(), req.user!.userId, req.params.id)) {
    res.status(404).json({ error: 'Recipe not found' });
    return;
  }
  res.json({ success: true });
});

export default router;
