// No image, context, provider response or meal description belongs in the usage ledger.
export const photoSchema = `
  CREATE TABLE IF NOT EXISTS photo_limits (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    daily INTEGER NOT NULL,
    monthly_cents INTEGER NOT NULL,
    warning_percent INTEGER NOT NULL
  );
  INSERT OR IGNORE INTO photo_limits VALUES (1, 10, 1000, 80);

  CREATE TABLE IF NOT EXISTS photo_disabled (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS photo_usage (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    request_id TEXT NOT NULL,
    time TEXT NOT NULL,
    model TEXT NOT NULL,
    outcome TEXT NOT NULL DEFAULT 'pending',
    reserved_micros INTEGER NOT NULL,
    cost_micros INTEGER,
    input_tokens INTEGER,
    cached_tokens INTEGER,
    output_tokens INTEGER,
    confirmation TEXT,
    UNIQUE(user_id, request_id)
  );
  CREATE INDEX IF NOT EXISTS idx_photo_time ON photo_usage(time);
  CREATE INDEX IF NOT EXISTS idx_photo_user_time ON photo_usage(user_id, time);

  CREATE TABLE IF NOT EXISTS photo_notices (
    notice_key TEXT PRIMARY KEY,
    subject TEXT NOT NULL,
    body TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_photo_notices_pending ON photo_notices(body IS NOT NULL) WHERE body IS NOT NULL;
`;
