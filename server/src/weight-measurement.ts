import { isWaistInches } from './waist.js';

export interface WeightLogInput {
  date: string;
  weightLbs?: number | null;
  time?: string | null;
  notes?: string | null;
  waistInches?: number | null;
}

export interface WeightLog {
  id: number;
  date: string;
  time: string;
  weight_lbs: number | null;
  waist_inches: number | null;
  notes: string | null;
}

export interface WeightHistory {
  logs: WeightLog[];
  // Older servers return only logs.
  weightLogs?: WeightLog[];
  latestWaist?: WeightLog | null;
}

export const missingMeasurementError = 'Enter a weight or waist measurement.';
export const weightTimeConflict = 'An entry already exists at that date and time.';
export const weightNotFound = 'Weight log not found';

export function invalidMeasurement(weightLbs: unknown, waistInches: unknown): string | undefined {
  if (weightLbs != null && (typeof weightLbs !== 'number' || !Number.isFinite(weightLbs) || weightLbs < 50 || weightLbs > 500)) {
    return 'Weight must be a number between 50 and 500 pounds';
  }
  if (waistInches != null && !isWaistInches(waistInches)) {
    return 'Waist must be a number between 20 and 60 inches';
  }
}

export function applyWeightChanges(reading: WeightLog, changes: Partial<WeightLogInput>): WeightLog {
  return {
    ...reading,
    date: changes.date ?? reading.date,
    time: changes.time === undefined ? reading.time || '' : changes.time || '',
    weight_lbs: changes.weightLbs === undefined ? reading.weight_lbs ?? null : changes.weightLbs,
    waist_inches: changes.waistInches === undefined ? reading.waist_inches ?? null : changes.waistInches,
    notes: changes.notes === undefined ? reading.notes : changes.notes || null,
  };
}
