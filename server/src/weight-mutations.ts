import type Database from 'better-sqlite3';
import {
  applyWeightChanges, missingMeasurementError, weightNotFound, weightTimeConflict,
  type WeightLog, type WeightLogInput,
} from './weight-measurement.js';

interface WeightReading extends WeightLog {
  user_id: number;
  created_at: string;
}

export function saveWeight(db: Database.Database, userId: number, input: WeightLogInput): WeightReading {
  return db.transaction(() => {
    const time = input.time || '';
    const weight = input.weightLbs ?? null;
    const waist = input.waistInches ?? null;
    const existing = db.prepare(`
      SELECT * FROM weight_logs WHERE user_id = ? AND date = ? AND time = ?
    `).get(userId, input.date, time) as WeightReading | undefined;
    const notes = weight == null && input.notes === undefined ? existing?.notes ?? null : input.notes || null;

    let id: number | bigint;
    if (existing) {
      id = existing.id;
      db.prepare(`
        UPDATE weight_logs SET weight_lbs = ?, waist_inches = ?, notes = ?
        WHERE id = ? AND user_id = ?
      `).run(weight ?? existing.weight_lbs, waist, notes, id, userId);
    } else {
      id = db.prepare(`
        INSERT INTO weight_logs (user_id, date, time, weight_lbs, waist_inches, notes)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(userId, input.date, time, weight, waist, notes).lastInsertRowid;
    }

    if (weight != null) {
      db.prepare('UPDATE users SET current_weight_lbs = ? WHERE id = ?').run(weight, userId);
    }
    return db.prepare('SELECT * FROM weight_logs WHERE id = ? AND user_id = ?').get(id, userId) as WeightReading;
  }).immediate();
}

export function editWeight(db: Database.Database, userId: number, id: number, changes: Partial<WeightLogInput>) {
  return db.transaction(() => {
    const find = db.prepare('SELECT * FROM weight_logs WHERE id = ? AND user_id = ?');
    const existing = find.get(id, userId) as WeightReading | undefined;
    if (!existing) return { status: 404, error: weightNotFound };

    const next = applyWeightChanges(existing, changes);
    if (next.weight_lbs == null && next.waist_inches == null) {
      return { status: 400, error: missingMeasurementError };
    }
    const conflict = db.prepare(`
      SELECT 1 FROM weight_logs WHERE user_id = ? AND date = ? AND time = ? AND id != ?
    `).get(userId, next.date, next.time, id);
    if (conflict) return { status: 409, error: weightTimeConflict };

    db.prepare(`
      UPDATE weight_logs SET date = ?, time = ?, weight_lbs = ?, waist_inches = ?, notes = ?
      WHERE id = ? AND user_id = ?
    `).run(next.date, next.time, next.weight_lbs, next.waist_inches, next.notes, id, userId);
    return { log: find.get(id, userId) as WeightReading };
  }).immediate();
}
