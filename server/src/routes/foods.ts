import { listRecipes } from '../signed-in-recipe.js';
import { rejectWrite, trackingWrite } from '../middleware/tracking-write.js';
import { Router, Request, Response } from 'express';
import { getDb } from '../db.js';
import * as foodStorage from '../food-storage.js';
import { requireAuth, optionalAuth } from '../middleware/auth.js';
import { createExternalFoodLookup } from '../external-food-lookup.js';

const router = Router();

// Forward to runtime fetch so the route transport adapter remains replaceable.
const externalFoodLookup = createExternalFoodLookup((input, init) => fetch(input, init));

// Search foods (local DB first, then APIs)
router.get('/search', optionalAuth, async (req: Request, res: Response) => {
  try {
    const query = (req.query.q as string || '').trim();
    if (!query) {
      res.json({ foods: [], external: [] });
      return;
    }

    const local = req.user ? foodStorage.searchSavedFoods(getDb(), req.user.userId, query) : [];
    const external = req.query.savedOnly === 'true' ? [] : await externalFoodLookup.search(query);
    if (req.user && req.query.includeLogFood === 'true') {
      const userId = req.user.userId;
      const matches = (text: string) => text.toLowerCase().includes(query.toLowerCase());
      const entered = foodStorage.listEnteredFoods(getDb(), userId)
        .filter(food => matches(food.name) || (food.brand && matches(food.brand)));
      const recipes = listRecipes(getDb(), userId).filter(recipe => matches(recipe.name));
      const ids = new Set(entered.map(food => food.id));
      res.json({ entered, recipes, foods: local.filter(food => !ids.has(food.id)), external });
      return;
    }
    res.json({ foods: local, external });
  } catch (e) {
    console.error('Food search error:', e);
    res.status(500).json({ error: 'Search failed' });
  }
});

// Barcode lookup
router.get('/barcode/:code', optionalAuth, async (req: Request, res: Response) => {
  try {
    const code = req.params.code as string;
    const db = getDb();
    const owner = req.user?.userId ?? null;

    // Check this caller's cache first. An unsigned caller only sees an unowned row.
    const cached = foodStorage.findBarcodeFood(db, owner, code);
    const cachedState = cached && foodStorage.barcodeFoodState(db, cached);
    if (cachedState === 'usable') {
      res.json({ food: cached });
      return;
    }

    const found = await externalFoodLookup.barcode(code);
    if (found && found.calories !== null) {
      res.json({
        food: req.apiToken?.access === 'read' ? foodStorage.previewBarcodeFood(found) : foodStorage.cacheBarcodeFood(db, owner, found),
      });
      return;
    }
    if (cachedState === 'doubtful') {
      res.json({ food: cached });
      return;
    }

    // Numbers nobody knows are not saved, so the next scan asks again.
    if (found) {
      res.status(404).json({
        error: 'We found the product but not its nutrition',
        product: {
          name: found.name === 'Unknown Product' ? cached?.name ?? '' : found.name,
          brand: found.brand ?? cached?.brand ?? null,
          barcode: code,
          servingSize: found.serving_size,
          servingUnit: found.serving_unit,
        },
      });
      return;
    }
    res.status(404).json({ error: 'Product not found' });
  } catch (e) {
    console.error('Barcode lookup error:', e);
    res.status(500).json({ error: 'Barcode lookup failed' });
  }
});

// Get user's custom foods
router.get('/custom', requireAuth, (req: Request, res: Response) => {
  res.json({ foods: foodStorage.listMyFoods(getDb(), req.user!.userId) });
});

// Get recent foods (foods the user has logged recently)
router.get('/recent', requireAuth, (req: Request, res: Response) => {
  res.json({ foods: foodStorage.listRecentFoods(getDb(), req.user!.userId) });
});

router.get('/entered', requireAuth, (req, res) => {
  const { userId } = req.user!;
  res.set('Cache-Control', 'private, no-store');
  res.json({
    userId,
    foods: foodStorage.listEnteredFoods(getDb(), userId),
    saved: foodStorage.listUnenteredFoods(getDb(), userId),
  });
});

// Create custom food
router.post('/', requireAuth, trackingWrite('createFood', 'Failed to create food', req => {
  const { name } = req.body;
  if (!name) {
    rejectWrite(400, 'Name is required');
  }

  const food = foodStorage.createCustomFood(getDb(), req.user!.userId, req.body);
  return { food };
}));

// Update custom food
router.put('/:id', requireAuth, trackingWrite('editFood', 'Failed to update food', req => {
  const food = foodStorage.updateFood(getDb(), req.user!.userId, req.params.id, req.body);
  if (!food) {
    rejectWrite(404, 'Food not found');
  }
  return { food };
}));

// Delete custom food
router.delete('/:id', requireAuth, trackingWrite('deleteFood', 'Failed to delete food', req => {
  if (!foodStorage.deleteFood(getDb(), req.user!.userId, req.params.id)) {
    rejectWrite(404, 'Food not found');
  }
  return { success: true };
}));

// Save an external food result to local DB for logging
router.post('/save-external', requireAuth, trackingWrite('saveExternalFood', 'Failed to save food', req => {
  const food = foodStorage.saveExternalFood(getDb(), req.user!.userId, req.body);
  return { food };
}));

export default router;
