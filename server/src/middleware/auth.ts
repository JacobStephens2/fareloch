import { Request, Response, NextFunction } from 'express';
import { acceptApiToken, tokenPrefix, type ApiCaller } from '../api-tokens.js';
import jwt from 'jsonwebtoken';
import { accountAcceptsLoginToken } from '../account-auth.js';
import { getDb } from '../db.js';

export interface AuthPayload {
  userId: number;
  email: string;
  firstName: string;
  tokenVersion: number;
}

declare global {
  namespace Express {
    interface Request {
      user?: { userId: number };
      login?: AuthPayload;
      apiToken?: ApiCaller;
    }
  }
}

function getSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error('JWT_SECRET is required');
  return secret;
}

export function signToken(payload: AuthPayload): string {
  return jwt.sign(payload, getSecret(), { expiresIn: '30d' });
}

function tokenCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict' as const,
    path: '/',
  };
}

export function setTokenCookie(res: Response, token: string) {
  res.cookie('token', token, {
    ...tokenCookieOptions(),
    maxAge: 30 * 24 * 60 * 60 * 1000,
  });
}

export function clearTokenCookie(res: Response) {
  res.cookie('token', '', {
    ...tokenCookieOptions(),
    maxAge: 0,
  });
}

function bearer(req: Request) {
  return /^Bearer +(.+)$/i.exec(req.headers.authorization ?? '')?.[1];
}

function extractToken(req: Request): string | undefined {
  // Never fall back to a different account's cookie for an explicit credential.
  return req.headers.authorization === undefined ? req.cookies?.token : bearer(req);
}

export function ownerOnly(req: Request, res: Response, next: NextFunction) {
  if (bearer(req)?.startsWith(tokenPrefix)) {
    res.status(403).json({ error: 'API tokens cannot manage account security.' });
    return;
  }
  next();
}

function isLoginPayload(payload: Partial<AuthPayload>): payload is AuthPayload {
  return Number.isInteger(payload.userId)
    && typeof payload.email === 'string'
    && typeof payload.firstName === 'string'
    && Number.isInteger(payload.tokenVersion);
}

function verifiedLoginToken(token: string): AuthPayload | undefined {
  try {
    const payload = jwt.verify(token, getSecret()) as Partial<AuthPayload>;
    return isLoginPayload(payload) ? payload : undefined;
  } catch {
    return undefined;
  }
}

function acceptedLoginToken(token: string): AuthPayload | undefined {
  const payload = verifiedLoginToken(token);
  if (!payload || !accountAcceptsLoginToken(getDb(), payload.userId, payload.tokenVersion)) {
    return undefined;
  }
  return payload;
}

export function presentedLoginToken(req: Request): AuthPayload | undefined {
  const token = extractToken(req);
  return token ? verifiedLoginToken(token) : undefined;
}

function authenticate(req: Request, res: Response, next: NextFunction, mode: 'required' | 'optional' | 'preview') {
  const token = extractToken(req);
  if (req.headers.authorization && token?.startsWith(tokenPrefix)) {
    res.set('Cache-Control', 'private, no-store');
    const caller = acceptApiToken(getDb(), token);
    if (!caller) {
      res.status(401).json({ error: 'Invalid or expired token' });
      return;
    }
    if (caller.access === 'read' && mode !== 'preview' && !['GET', 'HEAD'].includes(req.method)) {
      res.status(403).json({ error: 'Read/write API token required.' });
      return;
    }
    req.apiToken = caller;
    req.user = caller;
  } else {
    const login = token && acceptedLoginToken(token);
    if (login) {
      req.login = login;
      req.user = login;
    } else if (mode !== 'optional') {
      res.status(401).json({ error: token ? 'Invalid or expired token' : 'Not authenticated' });
      return;
    }
  }
  next();
}

export function optionalAuth(req: Request, res: Response, next: NextFunction) {
  authenticate(req, res, next, 'optional');
}

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  authenticate(req, res, next, 'required');
}

// A read-only calculation accepts a JSON draft too large for a query string.
export function requirePreviewAuth(req: Request, res: Response, next: NextFunction) {
  authenticate(req, res, next, 'preview');
}
