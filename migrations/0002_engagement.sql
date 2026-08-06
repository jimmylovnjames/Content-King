-- Automated engagement responses: comments we ingest + replies we send.
-- Replies happen ONLY on our own posts via official APIs — never DMs,
-- never other people's content (guardrail).

CREATE TABLE IF NOT EXISTS comments (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES posts(id),
  platform TEXT NOT NULL,
  external_comment_id TEXT NOT NULL UNIQUE,
  author_uid TEXT NOT NULL,
  author_handle TEXT NOT NULL,
  text TEXT NOT NULL,
  -- question | appreciation | skip (spam/toxic/own comment)
  classification TEXT NOT NULL,
  created_at INTEGER,
  fetched_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_comments_post ON comments(post_id);

CREATE TABLE IF NOT EXISTS replies (
  id TEXT PRIMARY KEY,
  comment_id TEXT NOT NULL UNIQUE REFERENCES comments(id),
  post_id TEXT NOT NULL REFERENCES posts(id),
  platform TEXT NOT NULL,
  text TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending_review','scheduled','posting','posted','failed','rejected')),
  external_id TEXT,
  posted_at INTEGER,
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_replies_status ON replies(status);
