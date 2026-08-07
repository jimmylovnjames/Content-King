-- content-engine D1 schema
-- Deterministic ids + UNIQUE natural keys everywhere = idempotent replays.

CREATE TABLE IF NOT EXISTS signals (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  raw TEXT NOT NULL,
  topic TEXT NOT NULL,
  velocity REAL NOT NULL,
  first_seen INTEGER NOT NULL,
  hash TEXT NOT NULL UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_signals_topic ON signals(topic);

CREATE TABLE IF NOT EXISTS drafts (
  id TEXT PRIMARY KEY,
  signal_id TEXT NOT NULL REFERENCES signals(id),
  platform TEXT NOT NULL,
  angle TEXT NOT NULL,
  hook TEXT NOT NULL,
  body TEXT NOT NULL,
  cta TEXT NOT NULL,
  variant_group TEXT NOT NULL,
  -- ASSUMPTION: explicit experiment columns added beyond the spec list so the
  -- (dimension, arm) of every draft is queryable without joins.
  variant_no INTEGER NOT NULL,
  dimension TEXT NOT NULL,
  arm TEXT NOT NULL,
  post_hour INTEGER NOT NULL,
  model TEXT NOT NULL,
  prompt_ver TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(signal_id, variant_no)
);
CREATE INDEX IF NOT EXISTS idx_drafts_signal ON drafts(signal_id);

CREATE TABLE IF NOT EXISTS assets (
  id TEXT PRIMARY KEY,
  draft_id TEXT NOT NULL REFERENCES drafts(id),
  kind TEXT NOT NULL CHECK (kind IN ('image','video','thumb')),
  r2_key TEXT NOT NULL,
  duration_ms INTEGER,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL,
  UNIQUE(draft_id, kind)
);

CREATE TABLE IF NOT EXISTS posts (
  id TEXT PRIMARY KEY,
  draft_id TEXT NOT NULL UNIQUE REFERENCES drafts(id),
  platform TEXT NOT NULL,
  account TEXT NOT NULL,
  external_id TEXT,
  posted_at INTEGER,
  permalink TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending_review','scheduled','posting','posted','failed','rejected')),
  error TEXT,
  -- scheduling/retry bookkeeping (beyond spec list, required for cron dispatch)
  scheduled_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  idempotency_key TEXT NOT NULL UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_posts_due ON posts(status, scheduled_at);

CREATE TABLE IF NOT EXISTS metrics (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES posts(id),
  t_offset INTEGER NOT NULL, -- hours after posting: 1 / 6 / 24 / 72
  impressions INTEGER NOT NULL,
  views INTEGER NOT NULL,
  likes INTEGER NOT NULL,
  comments INTEGER NOT NULL,
  shares INTEGER NOT NULL,
  saves INTEGER NOT NULL,
  ctr REAL NOT NULL,
  watch_pct REAL NOT NULL,
  engagement_score REAL NOT NULL,
  captured_at INTEGER NOT NULL,
  UNIQUE(post_id, t_offset)
);

CREATE TABLE IF NOT EXISTS engagers (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  handle TEXT NOT NULL,
  external_uid TEXT NOT NULL,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  interactions INTEGER NOT NULL DEFAULT 1,
  UNIQUE(platform, external_uid)
);

CREATE TABLE IF NOT EXISTS leads (
  id TEXT PRIMARY KEY,
  engager_id TEXT NOT NULL UNIQUE REFERENCES engagers(id),
  name TEXT,
  company TEXT,
  role TEXT,
  domain TEXT,
  email TEXT,
  source TEXT NOT NULL,      -- provenance of every enriched field (NZPA/GDPR)
  confidence REAL NOT NULL,
  icp_score REAL NOT NULL,
  status TEXT NOT NULL,
  enriched_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_leads_status ON leads(status);

CREATE TABLE IF NOT EXISTS experiments (
  id TEXT PRIMARY KEY,
  dimension TEXT NOT NULL,
  arm TEXT NOT NULL,
  draft_id TEXT NOT NULL UNIQUE REFERENCES drafts(id),
  post_id TEXT,
  outcome_metric TEXT,
  value REAL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_experiments_dim_arm ON experiments(dimension, arm);

CREATE TABLE IF NOT EXISTS learnings (
  id TEXT PRIMARY KEY,
  dimension TEXT NOT NULL,
  arm TEXT NOT NULL,
  n INTEGER NOT NULL,
  mean REAL NOT NULL,
  stderr REAL NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(dimension, arm)
);
