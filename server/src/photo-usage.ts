import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { SendMail } from './account-auth.js';
import type { PhotoAccess, PhotoItem, PhotoLimits, PhotoReport } from './photo-contract.js';
import { PhotoError, validItems, type Analysis, type PhotoProvider } from './photo-provider.js';
import { quickAddMeal } from './meal-log.js';
import { roundMacros } from './nutrition.js';

type Db = Database.Database;
export const administrator = () => (process.env.PHOTO_ADMIN_EMAIL || 'jacob@stephens.page').trim().toLowerCase();

export function limits(db: Db): PhotoLimits {
  return db.prepare(`SELECT daily, monthly_cents AS monthlyCents, warning_percent AS warningPercent
    FROM photo_limits`).get() as PhotoLimits;
}

function monthly(db: Db, time: string, userId?: number) {
  const month = time.slice(0, 7);
  return db.prepare(`SELECT
    COALESCE(SUM(cost_micros), 0) AS cost,
    COALESCE(SUM(CASE WHEN cost_micros IS NULL THEN reserved_micros ELSE 0 END), 0) AS held
    FROM photo_usage WHERE time >= ? AND time < ? AND (? IS NULL OR user_id = ?)`)
    .get(month, month + 'Z', userId ?? null, userId ?? null) as { cost: number; held: number };
}

export function photoAccess(db: Db, userId: number, provider: PhotoProvider, now: Date): PhotoAccess {
  const time = now.toISOString();
  const day = time.slice(0, 10);
  const reset = new Date(day).getTime() + 86400000;
  const { daily, monthlyCents } = limits(db);
  const { count } = db.prepare('SELECT count(*) AS count FROM photo_usage WHERE user_id = ? AND time >= ? AND time < ?')
    .get(userId, day, day + 'Z') as { count: number };
  const remaining = Math.max(0, daily - count);
  const verified = !!db.prepare('SELECT 1 FROM users WHERE id=? AND email_verified=1').get(userId);
  const result = { remaining, verified, reset: new Date(reset).toISOString() };
  if (!verified) return { ...result, blocked: 'Verify your email to analyze a photo.' };
  if (!provider.enabled) return { ...result, blocked: 'Photo analysis has not been configured.' };
  if (db.prepare('SELECT 1 FROM photo_disabled WHERE user_id=?').get(userId)) {
    return { ...result, blocked: 'Photo analysis is disabled for this account.' };
  }
  if (!remaining) return { ...result, blocked: 'Daily photo limit reached.' };
  const { cost, held } = monthly(db, time);
  if (cost + held + provider.reserve > monthlyCents * 10000) {
    return { ...result, reset: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString(),
      blocked: 'The remaining monthly budget cannot cover another photo.' };
  }
  return result;
}

// Check both limits and claim a slot under one write lock. No network I/O in the transaction.
export function reservePhoto(db: Db, userId: number, key: string, provider: PhotoProvider, now: Date) {
  return db.transaction(() => {
    if (db.prepare('SELECT 1 FROM photo_usage WHERE user_id=? AND request_id=?').get(userId, key)) {
      throw new PhotoError(409, 'This analysis has already been requested.');
    }
    const access = photoAccess(db, userId, provider, now);
    if (access.blocked) throw new PhotoError(429, access.blocked);
    const time = now.toISOString();
    const result = db.prepare(`INSERT INTO photo_usage(user_id, request_id, time, model, reserved_micros)
      VALUES (?, ?, ?, ?, ?)`).run(userId, key, time, provider.model, provider.reserve);
    return Number(result.lastInsertRowid);
  }).immediate();
}

const dollars = (micros: number) => '$' + (micros / 1e6).toFixed(6);
const summary = ({ cost, held }: { cost: number; held: number }) =>
  dollars(cost) + (held ? ' + ' + dollars(held) + ' reserved' : '');

function checkBudget(db: Db, time: string, total = monthly(db, time)) {
  const { monthlyCents, warningPercent } = limits(db);
  if (total.cost + total.held < monthlyCents * 10000 * warningPercent / 100) return;
  const month = time.slice(0, 7);
  db.prepare('INSERT OR IGNORE INTO photo_notices VALUES (?, ?, ?)').run(
    'budget-' + month, 'Fareloch photo budget warning',
    `${month} UTC usage and reservations: ${summary(total)} of ${dollars(monthlyCents * 10000)}. Warning threshold: ${warningPercent}%.`);
}

export function updateLimits(db: Db, { daily, monthlyCents, warningPercent }: PhotoLimits, now: Date) {
  db.transaction(() => {
    db.prepare('UPDATE photo_limits SET daily=?, monthly_cents=?, warning_percent=?')
      .run(daily, monthlyCents, warningPercent);
    checkBudget(db, now.toISOString());
  }).immediate();
}

export function settlePhoto(db: Db, id: number, provider: PhotoProvider, analysis: Analysis) {
  db.transaction(() => {
    const row = db.prepare(`SELECT u.email, p.time, p.user_id AS userId, p.reserved_micros AS reserved FROM photo_usage p
      JOIN users u ON p.user_id=u.id WHERE p.id=? AND p.outcome='pending'`).get(id) as
      { email: string; time: string; userId: number; reserved: number } | undefined;
    if (!row) return;
    const { usage, items } = analysis;
    const cost = usage ? provider.cost(usage) : analysis.rejected ? 0 : null;
    const outcome = items ? items.length ? 'estimated' : 'no food' : 'failed';
    db.prepare(`UPDATE photo_usage SET outcome=?, cost_micros=?, input_tokens=?, cached_tokens=?, output_tokens=?
      WHERE id=?`).run(outcome, cost, usage?.input ?? null, usage?.cached ?? null, usage?.output ?? null, id);

    const total = monthly(db, row.time);
    const notice = db.prepare('INSERT OR IGNORE INTO photo_notices VALUES (?, ?, ?)');
    if (row.email.toLowerCase() !== administrator()) {
      notice.run('usage-' + id, 'Fareloch photo analysis · ' + outcome, [
        'Account: ' + row.email, 'Time: ' + row.time, 'Outcome: ' + outcome,
        'Estimated cost: ' + (cost === null ? 'unknown, reserved ' + dollars(row.reserved) : dollars(cost)),
        'Account this month: ' + summary(monthly(db, row.time, row.userId)),
        'Fareloch this month: ' + summary(total),
      ].join('\n'));
    }
    checkBudget(db, row.time, total);
  }).immediate();
}

// Startup of the single API process. An interrupted provider call must never be
// repeated automatically. Keep its original reservation and notify the host.
export function recoverPhotoRequests(db: Db, provider: PhotoProvider) {
  const pending = db.prepare<[], { id: number }>("SELECT id FROM photo_usage WHERE outcome='pending'").all();
  for (const { id } of pending) settlePhoto(db, id, provider, {});
}

// One API process serves the deployment. Keep failed notices for the next
// delivery pass, and retain only a deduplication key after successful delivery.
export function photoMailer(db: () => Db, send: SendMail) {
  let running = false;
  return async () => {
    if (running) return;
    running = true;
    try {
      const pending = db().prepare<[number], { rowid: number; notice_key: string; subject: string; body: string }>(
        'SELECT rowid, * FROM photo_notices WHERE body IS NOT NULL AND rowid > ? ORDER BY rowid LIMIT 1');
      for (let notice = pending.get(0); notice; notice = pending.get(notice.rowid)) {
        try {
          await send({ to: administrator(), from: process.env.SMTP_FROM || 'noreply@fareloch.app',
            subject: notice.subject, text: notice.body });
          db().prepare('UPDATE photo_notices SET body=NULL WHERE notice_key=?').run(notice.notice_key);
        } catch {
          // Leave this notice pending for the next pass without delaying later notices.
          console.error('Photo notice delivery failed. Will retry.');
        }
      }
    } catch {
      console.error('Photo notice delivery failed. Will retry.');
    } finally { running = false; }
  };
}

function validDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

export function confirmPhoto(db: Db, userId: number, key: string, date: string, mealType: string, items: PhotoItem[]) {
  if (!validDate(date) || !['breakfast', 'lunch', 'dinner', 'snack'].includes(mealType)
    || !validItems(items) || !items.length) throw new PhotoError(400, 'Check the date, meal and all food amounts.');
  const entries = items.map(item => ({
    date, mealType, name: `${item.name.trim()} (${item.quantity} ${item.unit.trim()})`, ...roundMacros(item, 'stored'),
  }));
  const fingerprint = createHash('sha256').update(JSON.stringify(entries)).digest('hex');
  return db.transaction(() => {
    const row = db.prepare(`SELECT confirmation FROM photo_usage WHERE user_id=? AND request_id=?
      AND outcome IN ('estimated','no food')`).get(userId, key) as { confirmation: string | null } | undefined;
    if (!row) throw new PhotoError(404, 'Analysis unavailable.');
    if (row.confirmation && row.confirmation !== fingerprint) {
      throw new PhotoError(409, 'This photo was already logged. Check your dashboard.');
    }
    if (!row.confirmation) {
      for (const entry of entries) quickAddMeal(db, userId, entry);
      db.prepare('UPDATE photo_usage SET confirmation=? WHERE user_id=? AND request_id=?').run(fingerprint, userId, key);
    }
    return { count: entries.length };
  }).immediate();
}

export function photoReport(db: Db, adminId: number): PhotoReport {
  return {
    adminId, now: new Date().toISOString(), limits: limits(db),
    accounts: db.prepare<[], { id: number; email: string; disabled: number }>(`SELECT id, email, d.user_id IS NOT NULL AS disabled FROM users
      LEFT JOIN photo_disabled d ON users.id=d.user_id WHERE email_verified=1 ORDER BY email`)
      .all().map(a => ({ ...a, disabled: Boolean(a.disabled) })),
    usage: db.prepare(`SELECT time, user_id AS userId, model, outcome, input_tokens AS input,
      cached_tokens AS cached, output_tokens AS output, cost_micros AS costMicros, reserved_micros AS reservedMicros
      FROM photo_usage ORDER BY time DESC, id DESC`).all() as PhotoReport['usage'],
  };
}
