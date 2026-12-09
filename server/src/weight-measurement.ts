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

export function weightDateError(date: unknown, requireCalendarDate: boolean): string | undefined {
  if (typeof date !== 'string' || !date.trim()) return 'Date is required';
  if (!requireCalendarDate) return;
  const day = new Date(`${date}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(day.valueOf()) || day.toISOString().slice(0, 10) !== date) {
    return 'Enter a valid date.';
  }
}

export function invalidMeasurement(weightLbs: unknown, waistInches: unknown): string | undefined {
  if (weightLbs != null && (typeof weightLbs !== 'number' || !Number.isFinite(weightLbs) || weightLbs < 50 || weightLbs > 500)) {
    return 'Weight must be a number between 50 and 500 pounds';
  }
  if (waistInches != null && !isWaistInches(waistInches)) {
    return 'Waist must be a number between 20 and 60 inches';
  }
}

function clockTimeKey(time: string) {
  const value = time.trim();
  const parts = /^((?:[01]\d|2[0-3]):[0-5]\d)(?::([0-5]\d)(?:\.(\d+))?)?$/.exec(value);
  if (!parts) return value;
  const [, minutes, seconds = '00', fraction = ''] = parts;
  return `${minutes}:${seconds}.${fraction.replace(/0+$/, '')}`;
}

export function readingsAtTime<T extends WeightLog>(
  logs: readonly T[], date: string, time: string, includeEquivalentTimes: boolean,
): T[] {
  const sameDay = logs.filter(log => log.date === date);
  const exact = sameDay.filter(log => (log.time || '') === time);
  if (exact.length || !includeEquivalentTimes) return exact;
  const key = clockTimeKey(time);
  return sameDay.filter(log => clockTimeKey(log.time || '') === key);
}

export function loggedMeasurements(input: WeightLogInput, existing?: WeightLog) {
  return {
    weight_lbs: input.weightLbs ?? existing?.weight_lbs ?? null,
    waist_inches: input.waistInches ?? null,
    notes: input.weightLbs == null && input.notes === undefined ? existing?.notes ?? null : input.notes || null,
  };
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
