// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expect, it, vi } from 'vitest';

it.each([
  { hasTime: false, hasWaist: false },
  { hasTime: true, hasWaist: false },
  { hasTime: true, hasWaist: true },
])('migrates legacy Weight readings with time=$hasTime and waist=$hasWaist', async ({ hasTime, hasWaist }) => {
  const directory = mkdtempSync(join(tmpdir(), 'fareloch-waist-migration-'));
  const file = join(directory, 'test.db');
  const legacy = new Database(file);
  legacy.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY);
    INSERT INTO users (id) VALUES (1);
    CREATE TABLE weight_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id),
      date TEXT NOT NULL,
      ${hasTime ? "time TEXT NOT NULL DEFAULT ''," : ''}
      weight_lbs REAL NOT NULL,
      ${hasWaist ? 'waist_inches REAL,' : ''}
      notes TEXT,
      created_at TEXT,
      UNIQUE(user_id, date${hasTime ? ', time' : ''})
    );
    INSERT INTO weight_logs (id, user_id, date, weight_lbs, notes, created_at)
      VALUES (1, 1, '2026-11-03', 164, 'Legacy entry', '2026-11-03 07:00:00');
    INSERT INTO weight_logs (id, user_id, date, weight_lbs)
      VALUES (40, 1, '2026-11-04', 165);
    DELETE FROM weight_logs WHERE id = 40;
    ${hasTime ? "UPDATE weight_logs SET time = '07:00';" : ''}
    ${hasWaist ? "UPDATE weight_logs SET waist_inches = 31.4;" : ''}
  `);
  legacy.close();
  let db: Database.Database | undefined;
  try {
    vi.resetModules();
    db = (await import('./db.js')).initDb(file);
    expect(db.prepare('SELECT * FROM weight_logs').get()).toEqual({
      id: 1, user_id: 1, date: '2026-11-03', time: hasTime ? '07:00' : '', weight_lbs: 164,
      waist_inches: hasWaist ? 31.4 : null, notes: 'Legacy entry', created_at: '2026-11-03 07:00:00',
    });
    expect(db.prepare('SELECT target_waist_inches FROM users').get()).toEqual({ target_waist_inches: null });
    expect(db.prepare('SELECT token_version FROM users WHERE id = 1').get()).toEqual({ token_version: 0 });
    db.prepare('UPDATE weight_logs SET waist_inches = 30.8 WHERE id = 1').run();
    const newReading = db.prepare("INSERT INTO weight_logs (user_id, date, waist_inches) VALUES (1, '2026-11-04', 31.25)").run();
    expect(newReading.lastInsertRowid).toBe(41);
    db.prepare('UPDATE users SET target_waist_inches = 31.25 WHERE id = 1').run();
    db.close();
    vi.resetModules();
    db = (await import('./db.js')).initDb(file);
    expect(db.prepare('SELECT waist_inches FROM weight_logs WHERE id = 1').get()).toEqual({ waist_inches: 30.8 });
    expect(db.prepare('SELECT weight_lbs, waist_inches FROM weight_logs WHERE id = 41').get()).toEqual({
      weight_lbs: null, waist_inches: 31.25,
    });
    expect(db.prepare('SELECT target_waist_inches FROM users WHERE id = 1').get()).toEqual({ target_waist_inches: 31.25 });
  } finally {
    if (db?.open) db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it('adds the food lookup columns to an existing database without touching its rows', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'fareloch-food-migration-'));
  const file = join(directory, 'test.db');
  const legacy = new Database(file);
  legacy.exec(`
    CREATE TABLE foods (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, name TEXT NOT NULL, brand TEXT, barcode TEXT,
      serving_size REAL NOT NULL DEFAULT 1, serving_unit TEXT NOT NULL DEFAULT 'serving',
      calories REAL NOT NULL DEFAULT 0, carbs_g REAL NOT NULL DEFAULT 0, protein_g REAL NOT NULL DEFAULT 0,
      fat_g REAL NOT NULL DEFAULT 0, fiber_g REAL NOT NULL DEFAULT 0, sugar_g REAL NOT NULL DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'manual', source_id TEXT, created_at TEXT
    );
    INSERT INTO foods (id, name, source) VALUES (7, 'Blank beans', 'openfoodfacts');
  `);
  legacy.close();
  let db: Database.Database | undefined;
  try {
    vi.resetModules();
    db = (await import('./db.js')).initDb(file);
    expect(db.prepare('SELECT id, name, calories, not_known, fetched_at FROM foods').all()).toEqual([
      { id: 7, name: 'Blank beans', calories: 0, not_known: null, fetched_at: null },
    ]);
  } finally {
    if (db?.open) db.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
