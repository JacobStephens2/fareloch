import { createHash } from 'node:crypto';
import type { Request, RequestHandler } from 'express';
import { validateInput } from '../agent-input.js';
import { getDb } from '../db.js';

class WriteError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export function rejectWrite(status: number, message: string): never {
  throw new WriteError(status, message);
}

type WriteRequest = Request<Record<string, string>>;
type Operation = (req: WriteRequest) => Record<string, unknown>;

export function expireWriteResults() {
  getDb().prepare('DELETE FROM api_write_results WHERE expires_at <= ?').run(Date.now());
}

// A keyed operation and its successful JSON result share the same SQLite
// transaction. Keep operations synchronous and send only after commit.
function runWrite(req: WriteRequest, operation: Operation) {
  const key = req.get('Idempotency-Key');
  if (!req.apiToken || key === undefined) return operation(req);
  if (!/^[\x21-\x7e]{1,128}$/.test(key)) rejectWrite(400, 'Invalid Idempotency-Key.');
  const tokenId = req.apiToken.id;
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([req.method, req.originalUrl, req.body])).digest('hex');
  const db = getDb();
  return db.transaction(() => {
    expireWriteResults();
    const existing = db.prepare(`
      SELECT fingerprint, result FROM api_write_results WHERE token_id = ? AND request_key = ?
    `).get(tokenId, key) as { fingerprint: string; result: string } | undefined;
    if (existing) {
      if (existing.fingerprint !== fingerprint) rejectWrite(409, 'Idempotency-Key already used for another request.');
      return JSON.parse(existing.result);
    }
    const result = operation(req);
    db.prepare(`
      INSERT INTO api_write_results (token_id, request_key, fingerprint, result, expires_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(tokenId, key, fingerprint, JSON.stringify(result), Date.now() + 86_400_000);
    return result;
  }).immediate();
}

export function trackingWrite(operationId: string, failure: string, operation: Operation, logLabel = failure): RequestHandler<Record<string, string>> {
  return (req, res) => {
    try {
      res.json(runWrite(req, request => {
        if (request.apiToken) {
          const error = validateInput(operationId, request.body, request.params);
          if (error) rejectWrite(400, error);
        }
        return operation(request);
      }));
    } catch (error) {
      if (error instanceof WriteError) {
        res.status(error.status).json({ error: error.message });
        return;
      }
      if (error instanceof Error && 'code' in error && error.code === 'SQLITE_CONSTRAINT_FOREIGNKEY') {
        res.status(409).json({ error: 'A referenced record is missing or still in use.' });
        return;
      }
      console.error(logLabel, error);
      res.status(500).json({ error: failure });
    }
  };
}
