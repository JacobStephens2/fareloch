import type Database from 'better-sqlite3';
import {
  applyWeightChanges, loggedMeasurements, missingMeasurementError, readingsAtTime, weightNotFound, weightTimeConflict,
  type WeightLog, type WeightLogInput,
} from './weight-measurement.js';

interface WeightReading extends WeightLog {
  user_id: number;
  created_at: string;
}

function readingsForDate(db: Database.Database, userId: number, date: string) {
  return db.prepare('SELECT * FROM weight_logs WHERE user_id = ? AND date = ?').all(userId, date) as WeightReading[];
}

export function saveWeight(db: Database.Database, userId: number, input: WeightLogInput) {
  return db.transaction(() => {
    const time = input.time || '';
    const matches = readingsAtTime(readingsForDate(db, userId, input.date), input.date, time, input.weightLbs == null);
    if (matches.length > 1) return { status: 409, error: weightTimeConflict };
    const [existing] = matches;
    const { weight_lbs, waist_inches, notes } = loggedMeasurements(input, existing);

    let id: number | bigint;
    if (existing) {
      id = existing.id;
      db.prepare(`
        UPDATE weight_logs SET weight_lbs = ?, waist_inches = ?, notes = ?
        WHERE id = ? AND user_id = ?
      `).run(weight_lbs, waist_inches, notes, id, userId);
    } else {
      id = db.prepare(`
        INSERT INTO weight_logs (user_id, date, time, weight_lbs, waist_inches, notes)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(userId, input.date, time, weight_lbs, waist_inches, notes).lastInsertRowid;
    }

    if (input.weightLbs != null) {
      db.prepare('UPDATE users SET current_weight_lbs = ? WHERE id = ?').run(input.weightLbs, userId);
    }
    const log = db.prepare('SELECT * FROM weight_logs WHERE id = ? AND user_id = ?').get(id, userId) as WeightReading;
    return { log };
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
    if (next.date !== existing.date || next.time !== existing.time) {
      const otherReadings = readingsForDate(db, userId, next.date).filter(reading => reading.id !== id);
      if (readingsAtTime(otherReadings, next.date, next.time, true).length) {
        return { status: 409, error: weightTimeConflict };
      }
    }

    db.prepare(`
      UPDATE weight_logs SET date = ?, time = ?, weight_lbs = ?, waist_inches = ?, notes = ?
      WHERE id = ? AND user_id = ?
    `).run(next.date, next.time, next.weight_lbs, next.waist_inches, next.notes, id, userId);
    return { log: find.get(id, userId) as WeightReading };
  }).immediate();
}
