import { Router, Request, Response } from 'express';
import { getDb } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import {
  listRecipes, getRecipeDetail, getRecipeSummary, createRecipe, updateRecipe, copyRecipe, deleteRecipe, type RecipeId,
} from '../signed-in-recipe.js';

const router = Router();

function saveRecipe<T>(
  req: Request,
  write: (db: ReturnType<typeof getDb>, userId: number) => { id: RecipeId; body: T } | null,
) {
  const db = getDb();
  const userId = req.user!.userId;
  if (req.query.includeSummary !== 'true') return write(db, userId)?.body ?? null;
  return db.transaction(() => {
    const saved = write(db, userId);
    return saved && { ...saved.body, summary: getRecipeSummary(db, userId, saved.id) };
  })();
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
router.post('/', requireAuth, (req: Request, res: Response) => {
  try {
    const { name } = req.body;
    if (!name) {
      res.status(400).json({ error: 'Name is required' });
      return;
    }

    const saved = saveRecipe(req, (db, userId) => {
      const recipe = createRecipe(db, userId, req.body);
      return { id: recipe.id, body: { recipe } };
    });
    res.json(saved);
  } catch (e) {
    console.error('Create recipe error:', e);
    res.status(500).json({ error: 'Failed to create recipe' });
  }
});

// Update recipe
router.put('/:id', requireAuth, (req: Request<{ id: string }>, res: Response) => {
  try {
    const id = req.params.id;
    const saved = saveRecipe(req, (db, userId) => updateRecipe(db, userId, id, req.body).saved
      ? { id, body: { success: true } }
      : null);
    if (!saved) {
      res.status(404).json({ error: 'Recipe not found' });
      return;
    }

    res.json(saved);
  } catch (e) {
    console.error('Update recipe error:', e);
    res.status(500).json({ error: 'Failed to update recipe' });
  }
});

// Copy recipe
router.post('/:id/copy', requireAuth, (req: Request<{ id: string }>, res: Response) => {
  try {
    const saved = saveRecipe(req, (db, userId) => {
      const recipe = copyRecipe(db, userId, req.params.id);
      return recipe && { id: recipe.id, body: { recipe } };
    });
    if (!saved) {
      res.status(404).json({ error: 'Recipe not found' });
      return;
    }

    res.json(saved);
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
