import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { createAccountAuth } from '../account-auth.js';
import { getDb } from '../db.js';
import { administrator, photoReport, updateLimits } from '../photo-usage.js';
import { createLazyMailSender } from './auth.js';

const cookie = 'fareloch_photo_admin';
const duration = 8 * 60 * 60 * 1000;

export function createPhotoAdminRouter(deliver: () => Promise<void>) {
  const router = Router();
  const sessions = new Map<string, { id: number; version: number; expires: number }>();
  const auth = createAccountAuth({ db: getDb, sendMail: createLazyMailSender(), signToken: () => randomUUID() });
  const options = { httpOnly: true, secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict' as const, path: '/api/photo-admin' };
  const site = new URL(process.env.PHOTO_ADMIN_ORIGIN || 'https://admin.fareloch.app');

  router.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    const origin = req.get('origin');
    const sameSite = req.get('host') === site.host && (origin === site.origin || (!origin && req.method === 'GET'));
    if (req.headers.authorization || (process.env.NODE_ENV === 'production' && !sameSite)) {
      res.status(403).json({ error: 'Use the administration site.' });
      return;
    }
    next();
  });

  router.post('/login', async (req, res) => {
    try {
      const result = await auth.login(req.body);
      if (result.kind !== 'logged-in' || !result.user.emailVerified || result.user.email !== administrator()) {
        res.status(403).json({ error: 'Sign in with the verified administrator account.' });
        return;
      }
      const { id } = result.user;
      const row = getDb().prepare('SELECT token_version FROM users WHERE id=?').get(id) as { token_version: number };
      for (const [key, session] of sessions) if (session.expires <= Date.now()) sessions.delete(key);
      sessions.set(result.token, { id, version: row.token_version, expires: Date.now() + duration });
      res.cookie(cookie, result.token, { ...options, maxAge: duration }).json({ ok: true });
    } catch { res.status(500).json({ error: 'Could not sign in.' }); }
  });

  router.post('/logout', (req, res) => {
    sessions.delete(req.cookies?.[cookie]);
    res.clearCookie(cookie, options).json({ ok: true });
  });

  router.use((req, res, next) => {
    const session = sessions.get(req.cookies?.[cookie]);
    if (!session || session.expires <= Date.now() || !getDb().prepare(`SELECT 1 FROM users
      WHERE id=? AND token_version=? AND email=? AND email_verified=1`).get(session.id, session.version, administrator())) {
      res.status(401).json({ error: 'Administrator sign-in required.' });
      return;
    }
    res.locals.adminId = session.id;
    next();
  });

  router.get('/report', (_req, res) => { res.json(photoReport(getDb(), res.locals.adminId)); });
  router.put('/limits', (req, res) => {
    const { daily, monthlyCents, warningPercent } = req.body ?? {};
    if (![daily, monthlyCents, warningPercent].every(v => Number.isSafeInteger(v) && v >= 1)
      || daily > 10000 || monthlyCents > 100000000 || warningPercent > 100) {
      res.status(400).json({ error: 'Enter positive limits and a warning percentage up to 100.' });
      return;
    }
    updateLimits(getDb(), { daily, monthlyCents, warningPercent }, new Date());
    void deliver();
    res.json({ ok: true });
  });

  router.put('/access', (req, res) => {
    const { userId, disabled } = req.body ?? {};
    if (typeof disabled !== 'boolean' || !Number.isSafeInteger(userId)
      || !getDb().prepare('SELECT 1 FROM users WHERE id=?').get(userId)) {
      res.status(400).json({ error: 'Choose an account and access setting.' });
      return;
    }
    getDb().prepare(disabled ? 'INSERT OR IGNORE INTO photo_disabled VALUES (?)'
      : 'DELETE FROM photo_disabled WHERE user_id=?').run(userId);
    res.json({ ok: true });
  });
  return router;
}
