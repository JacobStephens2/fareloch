import { createHash, randomBytes } from 'node:crypto';
import bcrypt from 'bcrypt';
import type Database from 'better-sqlite3';
import type { AuthPayload } from './middleware/auth.js';

export const tokenPrefix = 'fl_';

export interface ApiCaller {
  id: number;
  userId: number;
  access: 'read' | 'write';
}

const metadata = `id, name, access, created_at AS createdAt, expires_at AS expiresAt, last_used_at AS lastUsedAt`;

function digest(secret: string) {
  return createHash('sha256').update(secret).digest('hex');
}

export function listTokens(db: Database.Database, userId: number) {
  return db.prepare(`SELECT ${metadata} FROM api_tokens WHERE user_id = ? ORDER BY id DESC`).all(userId);
}

export function revokeToken(db: Database.Database, userId: number, id: string) {
  return db.prepare('DELETE FROM api_tokens WHERE user_id = ? AND id = ?').run(userId, id).changes === 1;
}

export async function issueToken(db: Database.Database, login: AuthPayload, input: {
  name?: unknown; access?: unknown; expiresInDays?: unknown; currentPassword?: unknown;
}) {
  const { name, access = 'read', expiresInDays = 90, currentPassword } = input;
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 80 ||
      (access !== 'read' && access !== 'write') ||
      (expiresInDays !== 30 && expiresInDays !== 90 && expiresInDays !== 365) ||
      typeof currentPassword !== 'string' || !currentPassword) {
    return { status: 400, error: 'Enter a name (1–80 characters), access level, expiration and current password.' };
  }
  const { userId, tokenVersion } = login;
  const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(userId) as { password_hash: string } | undefined;
  if (!row || !await bcrypt.compare(currentPassword, row.password_hash)) {
    return { status: 403, error: 'Current password is incorrect.' };
  }
  const secret = tokenPrefix + randomBytes(32).toString('base64url');
  const now = Date.now();
  // A logout or password change during bcrypt must also end the pending grant.
  const token = db.prepare(`
    INSERT INTO api_tokens (user_id, name, digest, access, created_at, expires_at)
    SELECT id, ?, ?, ?, ?, ? FROM users WHERE id = ? AND token_version = ? AND password_hash = ?
    RETURNING ${metadata}
  `).get(name.trim(), digest(secret), access, new Date(now).toISOString(),
    new Date(now + expiresInDays * 86_400_000).toISOString(), userId, tokenVersion, row.password_hash);
  if (!token) return { status: 401, error: 'Sign in again to create a token.' };
  return { token, secret };
}

export function acceptApiToken(db: Database.Database, secret: string): ApiCaller | undefined {
  const now = new Date().toISOString();
  return db.prepare<[string, string, string], ApiCaller>(`
    UPDATE api_tokens SET last_used_at = ? WHERE digest = ? AND expires_at > ?
    RETURNING id, user_id AS userId, access
  `).get(now, digest(secret), now);
}
