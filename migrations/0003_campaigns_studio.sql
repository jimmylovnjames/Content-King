-- Campaigns + studio fields. Copy-paste mode reuses pending_review
-- (human must act) and dispatch skips API publish when COPY_PASTE_MODE=on.

CREATE TABLE IF NOT EXISTS campaigns (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  goal TEXT NOT NULL DEFAULT '',
  brief TEXT NOT NULL DEFAULT '',
  tone TEXT NOT NULL DEFAULT 'direct',
  cta_pref TEXT NOT NULL DEFAULT 'comment_prompt',
  platforms TEXT NOT NULL DEFAULT '["facebook"]',
  post_hours TEXT NOT NULL DEFAULT '[7,12,18,21]',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','archived')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

ALTER TABLE drafts ADD COLUMN campaign_id TEXT REFERENCES campaigns(id);
ALTER TABLE posts ADD COLUMN campaign_id TEXT REFERENCES campaigns(id);
CREATE INDEX IF NOT EXISTS idx_drafts_campaign ON drafts(campaign_id);
CREATE INDEX IF NOT EXISTS idx_posts_campaign ON posts(campaign_id);

-- Local-LLM suggested replies (Jimmy copies them into Facebook).
ALTER TABLE replies ADD COLUMN suggested_by TEXT;
ALTER TABLE replies ADD COLUMN source TEXT DEFAULT 'cloud';

INSERT OR IGNORE INTO campaigns (id, name, goal, brief, tone, cta_pref, platforms, post_hours, status, created_at, updated_at)
VALUES (
  'camp_jimmy_default',
  'Jimmy James — always on',
  'Grow the page and start conversations with NZ operators',
  'Practical founder takes. Money, time, leverage. No fluff. Speak as Jimmy.',
  'direct',
  'comment_prompt',
  '["facebook"]',
  '[7,12,18,21]',
  'active',
  0,
  0
);
