import { rejectWrite, trackingWrite } from '../middleware/tracking-write.js';
import { Router } from 'express';
import { getDb } from '../db.js';
import { requireAuth } from '../middleware/auth.js';

const router = Router();

export function isWorkoutDay(userId: number, date: string) {
  return !!getDb().prepare('SELECT 1 FROM workout_days WHERE user_id = ? AND date = ?').get(userId, date);
}

router.get<{ date: string }>('/:date', requireAuth, (req, res) => {
  res.json({ isWorkoutDay: isWorkoutDay(req.user!.userId, req.params.date) });
});

router.put('/:date', requireAuth, trackingWrite('setWorkoutDay', 'Failed to update workout-days', req => {
  const db = getDb();
  const { isWorkoutDay } = req.body;
  if (typeof isWorkoutDay !== 'boolean') rejectWrite(400, 'isWorkoutDay must be a boolean.');
  if (isWorkoutDay) {
    db.prepare('INSERT OR IGNORE INTO workout_days (user_id, date) VALUES (?, ?)')
      .run(req.user!.userId, req.params.date);
  } else {
    db.prepare('DELETE FROM workout_days WHERE user_id = ? AND date = ?')
      .run(req.user!.userId, req.params.date);
  }
  return { isWorkoutDay: !!isWorkoutDay };
}));

export default router;
