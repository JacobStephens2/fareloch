import { Router } from 'express';
import { getDb } from '../db.js';
import { issueToken, listTokens, revokeToken } from '../api-tokens.js';
import { ownerOnly, requireAuth } from '../middleware/auth.js';

const router = Router();
router.use(ownerOnly, requireAuth, (_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});

router.get('/', (req, res) => {
  res.json({ tokens: listTokens(getDb(), req.login!.userId) });
});

router.post('/', async (req, res) => {
  try {
    const result = await issueToken(getDb(), req.login!, req.body ?? {});
    if (result.status) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.status(201).json(result);
  } catch {
    res.status(500).json({ error: 'Could not create API token.' });
  }
});

router.delete('/:id', (req, res) => {
  if (!revokeToken(getDb(), req.login!.userId, req.params.id)) {
    res.status(404).json({ error: 'Token not found.' });
    return;
  }
  res.json({ success: true });
});

export default router;
