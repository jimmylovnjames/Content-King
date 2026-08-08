-- Premium features migration.
--   * signals.origin  — provenance of a signal. NULL = organic (scout);
--     'echo:<post_id>' = self-referential follow-up spawned by a winning post.
--   * anomalies       — Sentinel log: posts whose engagement fell far below the
--     per-platform baseline (possible shadowban / platform throttling).

ALTER TABLE signals ADD COLUMN origin TEXT;
CREATE INDEX IF NOT EXISTS idx_signals_origin ON signals(origin);

CREATE TABLE IF NOT EXISTS anomalies (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES posts(id),
  platform TEXT NOT NULL,
  kind TEXT NOT NULL,          -- e.g. 'shadowban_suspected'
  baseline REAL NOT NULL,      -- rolling per-platform mean engagement at the outcome offset
  observed REAL NOT NULL,      -- this post's engagement at the outcome offset
  ratio REAL NOT NULL,         -- observed / baseline
  detail TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE(post_id, kind)        -- one anomaly of each kind per post = idempotent replays
);
CREATE INDEX IF NOT EXISTS idx_anomalies_created ON anomalies(created_at);
