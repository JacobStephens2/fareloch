import { calculateWeightTrend, type WeightReading } from '../weight-trend.js';
import { readProfile } from '../profile.js';
import { rejectWrite, trackingWrite } from '../middleware/tracking-write.js';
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
  const includeSummary = req.query.includeSummary === 'true';
  if (includeSummary && (limit < 1 || limit > 365)) {
    res.status(400).json({ error: 'Summary limit must be between 1 and 365.' });
    return;
  }
  const entries = db.prepare(`
    SELECT * FROM weight_logs
    WHERE user_id = ?
    ORDER BY date DESC, time DESC
    LIMIT ?
  `).all(req.user!.userId, limit);
  // Older Android clients use logs directly for their weight chart and trend.
  const logs = db.prepare<[number, number], WeightReading>(`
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
  if (includeSummary) {
    const ceiling = readProfile(db, req.user!.userId)?.targetWaistInches ?? null;
    const waist = (latestWaist as { waist_inches: number } | null)?.waist_inches;
    const trend = calculateWeightTrend([...logs].reverse());
    res.json({ logs, entries, latestWaist, trend, targetWaistInches: ceiling,
      aboveCeiling: waist == null || ceiling == null ? null : waist > ceiling });
    return;
  }
  res.json({ logs, entries, latestWaist });
});

// Log weight
router.post('/', requireAuth, trackingWrite('logMeasurement', 'Failed to log weight', req => {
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
    rejectWrite(400, error);
  }

  const result = saveWeight(db, req.user!.userId, { date, weightLbs, notes, time, waistInches });
  if (result.error) {
    rejectWrite(result.status, result.error);
  }
  return { log: result.log };
}));

router.put('/:id', requireAuth, trackingWrite('editMeasurement', 'Failed to edit measurement', req => {
  const id = Number(req.params.id);
  if (!/^\d+$/.test(req.params.id) || !Number.isSafeInteger(id) || id <= 0) {
    rejectWrite(404, weightNotFound);
  }
  const { date, time, weightLbs, waistInches, notes } = req.body;
  const dateError = date === undefined ? undefined : weightDateError(date, true);
  const error = dateError ?? (time != null && typeof time !== 'string' ? 'Time must be text'
    : notes != null && typeof notes !== 'string' ? 'Notes must be text'
    : invalidMeasurement(weightLbs, waistInches));
  if (error) {
    rejectWrite(400, error);
  }

  const result = editWeight(getDb(), req.user!.userId, id, { date, time, weightLbs, waistInches, notes });
  if (result.error) {
    rejectWrite(result.status, result.error);
  }
  return { log: result.log };
}));

// Delete weight log
router.delete('/:id', requireAuth, trackingWrite('deleteMeasurement', 'Failed to delete weight log', req => {
  const db = getDb();
  const result = db.prepare('DELETE FROM weight_logs WHERE id = ? AND user_id = ?').run(req.params.id, req.user!.userId);
  if (result.changes === 0) {
    rejectWrite(404, 'Weight log not found');
  }
  return { success: true };
}));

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
