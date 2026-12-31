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

    // Let saved matches reach the caller without waiting for external services.
    if (req.query.savedOnly === 'true') {
      res.json({ foods: local, external: [] });
      return;
    }

    const external = await externalFoodLookup.search(query);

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
      res.json({ food: foodStorage.cacheBarcodeFood(db, owner, found) });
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
router.post('/', requireAuth, (req: Request, res: Response) => {
  try {
    const { name } = req.body;
    if (!name) {
      res.status(400).json({ error: 'Name is required' });
      return;
    }

    const food = foodStorage.createCustomFood(getDb(), req.user!.userId, req.body);
    res.json({ food });
  } catch (e) {
    console.error('Create food error:', e);
    res.status(500).json({ error: 'Failed to create food' });
  }
});

// Update custom food
router.put('/:id', requireAuth, (req: Request<{ id: string }>, res: Response) => {
  try {
    const food = foodStorage.updateFood(getDb(), req.user!.userId, req.params.id, req.body);
    if (!food) {
      res.status(404).json({ error: 'Food not found' });
      return;
    }
    res.json({ food });
  } catch (e) {
    console.error('Update food error:', e);
    res.status(500).json({ error: 'Failed to update food' });
  }
});

// Delete custom food
router.delete('/:id', requireAuth, (req: Request<{ id: string }>, res: Response) => {
  if (!foodStorage.deleteFood(getDb(), req.user!.userId, req.params.id)) {
    res.status(404).json({ error: 'Food not found' });
    return;
  }
  res.json({ success: true });
});

// Save an external food result to local DB for logging
router.post('/save-external', requireAuth, (req: Request, res: Response) => {
  try {
    const food = foodStorage.saveExternalFood(getDb(), req.user!.userId, req.body);
    res.json({ food });
  } catch (e) {
    console.error('Save external food error:', e);
    res.status(500).json({ error: 'Failed to save food' });
  }
});

export default router;
