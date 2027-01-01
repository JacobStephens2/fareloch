import express, { Router, type ErrorRequestHandler, type RequestHandler } from 'express';
import { getDb } from '../db.js';
import { requireAuth, ownerOnly } from '../middleware/auth.js';
import { maxContext } from '../photo-contract.js';
import { PhotoError, photoProvider, preparePhoto, type Analysis } from '../photo-provider.js';
import { confirmPhoto, photoAccess, photoMailer, reservePhoto, settlePhoto } from '../photo-usage.js';
import { createLazyMailSender } from './auth.js';

export const deliverPhotoMail = photoMailer(getDb, createLazyMailSender());

const validateRequest: RequestHandler = (req, _res, next) => {
  const requestId = req.body?.requestId;
  if (typeof requestId !== 'string' || !/^[a-z0-9-]{20,64}$/i.test(requestId)) {
    throw new PhotoError(400, 'Invalid request identifier.');
  }
  next();
};

// Avoid including parser details, images, notes or provider output in errors.
const photoError: ErrorRequestHandler = (error, _req, res, _next) => {
  if (error instanceof PhotoError) res.status(error.status).json({ error: error.message });
  else if (error.type === 'entity.too.large') res.status(413).json({ error: 'Choose a smaller photo.' });
  else if (error.type === 'entity.parse.failed') res.status(400).json({ error: 'Invalid photo request.' });
  else res.status(500).json({ error: 'Unable to process this photo request.' });
};

export function createPhotoRouter(provider = photoProvider(), deliver = deliverPhotoMail) {
  const router = Router();
  router.use(ownerOnly, requireAuth, (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (!req.login) throw new PhotoError(403, 'Sign in to use photo analysis.');
    const access = photoAccess(getDb(), req.login.userId, provider, new Date());
    if (req.method === 'POST' && !access.verified) throw new PhotoError(403, 'Verify your email first.');
    res.locals.access = access;
    next();
  });

  router.get('/access', (_req, res) => { res.json(res.locals.access); });

  // A final daily slot or budget reservation must never block confirmation.
  router.post('/confirm', express.json(), validateRequest, (req, res) => {
    const { requestId, date, mealType, items } = req.body;
    res.json(confirmPhoto(getDb(), req.login!.userId, requestId, date, mealType, items));
  });

  router.post('/analyze', express.json({ limit: '2mb' }), validateRequest, async (req, res, next) => {
    try {
      const { requestId, image, context = '' } = req.body;
      if (res.locals.access.blocked) throw new PhotoError(429, res.locals.access.blocked);
      if (typeof context !== 'string' || context.length > maxContext) throw new PhotoError(400, 'Shorten the photo note.');
      const clean = await preparePhoto(image);
      const db = getDb();
      const id = reservePhoto(db, req.login!.userId, requestId, provider, new Date());
      let analysis: Analysis;
      try {
        analysis = await provider.analyze(clean, context);
      } catch {
        analysis = {}; // A timed-out request may still have incurred charges.
      }
      settlePhoto(db, id, provider, analysis);
      void deliver();
      if (!analysis.items) throw new PhotoError(502, 'Could not analyze this photo. Try another photo or enter the food manually.');
      res.json({ items: analysis.items });
    } catch (error) { next(error); }
  });
  router.use(photoError);
  return router;
}
