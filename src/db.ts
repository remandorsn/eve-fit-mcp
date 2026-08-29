import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

let instance: DatabaseSync | null = null;

export function openDb(): DatabaseSync {
  if (instance) return instance;
  fs.mkdirSync(path.dirname(config.dbFile), { recursive: true });
  const fresh = !fs.existsSync(config.dbFile);
  const db = new DatabaseSync(config.dbFile);
  if (fresh) initSchema(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS alpha_skill_limits (
      skill_type_id INTEGER PRIMARY KEY,
      max_level INTEGER NOT NULL
    ) WITHOUT ROWID;
  `);
  instance = db;
  return db;
}

function initSchema(db: DatabaseSync): void {
  db.exec(`
    PRAGMA journal_mode = WAL;

    CREATE TABLE meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    ) WITHOUT ROWID;

    CREATE TABLE categories (
      category_id INTEGER PRIMARY KEY,
      name TEXT NOT NULL
    ) WITHOUT ROWID;

    CREATE TABLE groups (
      group_id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      category_id INTEGER NOT NULL
    ) WITHOUT ROWID;

    CREATE TABLE market_groups (
      market_group_id INTEGER PRIMARY KEY,
      name TEXT,
      parent_id INTEGER
    ) WITHOUT ROWID;

    CREATE TABLE types (
      type_id     INTEGER PRIMARY KEY,
      name        TEXT NOT NULL,
      name_lower  TEXT NOT NULL,
      name_ru     TEXT,
      description TEXT,
      group_id    INTEGER NOT NULL,
      category_id INTEGER NOT NULL,
      market_group_id INTEGER,
      volume      REAL,
      mass        REAL,
      published   INTEGER NOT NULL DEFAULT 0
    ) WITHOUT ROWID;

    CREATE INDEX idx_types_name_lower ON types(name_lower);
    CREATE INDEX idx_types_group ON types(group_id);

    CREATE TABLE attributes (
      attribute_id  INTEGER PRIMARY KEY,
      name          TEXT NOT NULL UNIQUE,
      display_name  TEXT,
      default_value REAL NOT NULL DEFAULT 0,
      high_is_good  INTEGER,
      stacked       INTEGER
    ) WITHOUT ROWID;

    CREATE INDEX idx_attributes_name ON attributes(name);

    CREATE TABLE type_attributes (
      type_id      INTEGER NOT NULL,
      attribute_id INTEGER NOT NULL,
      value        REAL NOT NULL,
      PRIMARY KEY (type_id, attribute_id)
    ) WITHOUT ROWID;

    CREATE TABLE effects (
      effect_id INTEGER PRIMARY KEY,
      name      TEXT NOT NULL,
      category  INTEGER NOT NULL,
      modifiers TEXT
    ) WITHOUT ROWID;

    CREATE INDEX idx_effects_name ON effects(name);

    CREATE TABLE type_effects (
      type_id    INTEGER NOT NULL,
      effect_id  INTEGER NOT NULL,
      is_default INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (type_id, effect_id)
    ) WITHOUT ROWID;

    CREATE INDEX idx_type_effects_effect ON type_effects(effect_id);

    CREATE TABLE price_cache (
      type_id    INTEGER PRIMARY KEY,
      sell_max   REAL,
      buy_max    REAL,
      fetched_at INTEGER NOT NULL
    ) WITHOUT ROWID;

    CREATE TABLE alpha_skill_limits (
      skill_type_id INTEGER PRIMARY KEY,
      max_level INTEGER NOT NULL
    ) WITHOUT ROWID;
  `);
}

export function getMeta(db: DatabaseSync, key: string): string | null {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  return row?.value ?? null;
}

export function setMeta(db: DatabaseSync, key: string, value: string): void {
  db.prepare(
    'INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value'
  ).run(key, value);
}
