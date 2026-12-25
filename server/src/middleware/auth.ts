import { Request, Response, NextFunction } from 'express';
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
      user?: AuthPayload;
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

function extractToken(req: Request): string | undefined {
  const header = req.headers.authorization;
  if (header && header.startsWith('Bearer ')) {
    return header.slice(7);
  }
  return req.cookies?.token;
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

export function optionalAuth(req: Request, res: Response, next: NextFunction) {
  const token = extractToken(req);
  if (token) {
    const payload = acceptedLoginToken(token);
    if (payload) req.user = payload;
  }
  next();
}

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  const token = extractToken(req);
  if (!token) {
    res.status(401).json({ error: 'Not authenticated' });
    return;
  }
  const payload = acceptedLoginToken(token);
  if (!payload) {
    res.status(401).json({ error: 'Invalid or expired token' });
    return;
  }
  req.user = payload;
  next();
}
