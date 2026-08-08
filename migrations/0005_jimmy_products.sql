-- Jimmy James mode + product marketing.
--   * products          — Jimmy's catalogue. Forge weaves active products into a
--     share of drafts (cfg:product_ratio) when product pitching is on.
--   * drafts.product_id / posts.product_id — attribution: which product a piece
--     of content markets, so /api/products can report per-product performance.

CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  tagline TEXT NOT NULL DEFAULT '',       -- one-line pitch woven into copy
  description TEXT NOT NULL DEFAULT '',   -- longer context for the LLM prompt
  url TEXT NOT NULL DEFAULT '',           -- landing page; UTM params appended at forge time
  price TEXT NOT NULL DEFAULT '',         -- display string, e.g. "$49" or "from $19/mo"
  priority INTEGER NOT NULL DEFAULT 1,    -- rotation weight: higher = featured more often
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_products_status ON products(status);

ALTER TABLE drafts ADD COLUMN product_id TEXT REFERENCES products(id);
ALTER TABLE posts ADD COLUMN product_id TEXT REFERENCES products(id);
CREATE INDEX IF NOT EXISTS idx_drafts_product ON drafts(product_id);
CREATE INDEX IF NOT EXISTS idx_posts_product ON posts(product_id);
