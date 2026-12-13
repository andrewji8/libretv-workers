-- D1 migration: 0001_init.sql
-- 应用方式：wrangler d1 migrations apply mqtv
-- 或在 Cloudflare 控制台 D1 数据库编辑器中手动执行。

CREATE TABLE IF NOT EXISTS site_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  data TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT OR IGNORE INTO site_config (id, data, revision) VALUES (1, '{}', 0);

CREATE TABLE IF NOT EXISTS source_presets (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  data TEXT NOT NULL,
  synced_at TEXT NOT NULL,
  catalog_source TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS source_sync_report (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  data TEXT NOT NULL,
  executed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS visitor_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ukey_hash TEXT NOT NULL,
  day TEXT NOT NULL,
  first_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(ukey_hash, day)
);
CREATE INDEX IF NOT EXISTS idx_visitor_day ON visitor_events(day);
CREATE INDEX IF NOT EXISTS idx_visitor_hash ON visitor_events(ukey_hash);

CREATE TABLE IF NOT EXISTS source_health (
  source_key TEXT PRIMARY KEY,
  last_success_at TEXT NOT NULL,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  disabled_until TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS catalog_defs (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
