import { Router, Request, Response } from 'express';
import { getDb } from '../db.js';
import { requireAuth } from '../middleware/auth.js';
import { invalidMeasurement, missingMeasurementError, weightDateError, weightNotFound } from '../weight-measurement.js';
import { editWeight, saveWeight } from '../weight-mutations.js';

const router = Router();

// Get weight logs
router.get('/', requireAuth, (req: Request, res: Response) => {
  const db = getDb();
  const limit = parseInt(req.query.limit as string) || 90;
  const entries = db.prepare(`
    SELECT * FROM weight_logs
    WHERE user_id = ?
    ORDER BY date DESC, time DESC
    LIMIT ?
  `).all(req.user!.userId, limit);
  // Older Android clients use logs directly for their weight chart and trend.
  const logs = db.prepare(`
    SELECT * FROM weight_logs
    WHERE user_id = ? AND weight_lbs IS NOT NULL
    ORDER BY date DESC, time DESC
    LIMIT ?
  `).all(req.user!.userId, limit);
  const latestWaist = db.prepare(`
    SELECT * FROM weight_logs
    WHERE user_id = ? AND waist_inches IS NOT NULL
    ORDER BY date DESC, time DESC
    LIMIT 1
  `).get(req.user!.userId) ?? null;
  res.json({ logs, entries, latestWaist });
});

// Log weight
router.post('/', requireAuth, (req: Request, res: Response) => {
  try {
    const db = getDb();
    const { date, weightLbs: suppliedWeight, notes, time, waistInches } = req.body;
    // Keep accepting numeric strings from existing API callers.
    let weightLbs = suppliedWeight;
    if (typeof suppliedWeight === 'string') {
      const value = suppliedWeight.trim();
      weightLbs = value ? Number(value) : null;
    }
    const error = weightDateError(date, weightLbs == null)
      ?? invalidMeasurement(weightLbs, waistInches)
      ?? (weightLbs == null && waistInches == null ? missingMeasurementError : undefined);
    if (error) {
      res.status(400).json({ error });
      return;
    }

    const result = saveWeight(db, req.user!.userId, { date, weightLbs, notes, time, waistInches });
    if (result.error) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({ log: result.log });
  } catch (e) {
    console.error('Log weight error:', e);
    res.status(500).json({ error: 'Failed to log weight' });
  }
});

router.put('/:id', requireAuth, (req: Request<{ id: string }>, res: Response) => {
  try {
    const id = Number(req.params.id);
    if (!/^\d+$/.test(req.params.id) || !Number.isSafeInteger(id) || id <= 0) {
      res.status(404).json({ error: weightNotFound });
      return;
    }
    const { date, time, weightLbs, waistInches, notes } = req.body;
    const dateError = date === undefined ? undefined : weightDateError(date, true);
    const error = dateError ?? (time != null && typeof time !== 'string' ? 'Time must be text'
      : notes != null && typeof notes !== 'string' ? 'Notes must be text'
      : invalidMeasurement(weightLbs, waistInches));
    if (error) {
      res.status(400).json({ error });
      return;
    }

    const result = editWeight(getDb(), req.user!.userId, id, { date, time, weightLbs, waistInches, notes });
    if (result.error) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({ log: result.log });
  } catch (e) {
    console.error('Edit weight error:', e);
    res.status(500).json({ error: 'Failed to edit measurement' });
  }
});

// Delete weight log
router.delete('/:id', requireAuth, (req: Request, res: Response) => {
  const db = getDb();
  const result = db.prepare('DELETE FROM weight_logs WHERE id = ? AND user_id = ?').run(req.params.id, req.user!.userId);
  if (result.changes === 0) {
    res.status(404).json({ error: 'Weight log not found' });
    return;
  }
  res.json({ success: true });
});

// Export weight as CSV
router.get('/export/csv', requireAuth, (req: Request, res: Response) => {
  const db = getDb();
  const logs = db.prepare('SELECT date, time, weight_lbs, waist_inches, notes FROM weight_logs WHERE user_id = ? ORDER BY date DESC, time DESC').all(req.user!.userId) as any[];

  const header = 'Date,Time,Weight(lbs),Waist(in),Notes';
  const rows = logs.map((l: any) => {
    const esc = (s: string | null) => s ? `"${s.replace(/"/g, '""')}"` : '';
    return `${l.date},${l.time || ''},${l.weight_lbs ?? ''},${l.waist_inches ?? ''},${esc(l.notes)}`;
  });

  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', 'attachment; filename=fareloch-weight.csv');
  res.send([header, ...rows].join('\n'));
});

export default router;
