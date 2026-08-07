-- Three sample signals so the loop can be exercised end-to-end offline.
-- Run: npm run db:seed:local  (after db:migrate:local)
INSERT OR IGNORE INTO signals (id, source, url, title, raw, topic, velocity, first_seen, hash) VALUES
  ('s_seed000000000000000001', 'seed', 'https://example.com/ai-video-tools',
   'New AI video tools are collapsing production costs for small brands',
   '{"seed":true}', 'ai video tools', 6.5, strftime('%s','now')*1000,
   'seedhash0000000000000000000000000000000000000000000000000000001'),
  ('s_seed000000000000000002', 'seed', 'https://example.com/tiktok-search',
   'TikTok search is quietly replacing Google for how-to queries',
   '{"seed":true}', 'tiktok search', 4.2, strftime('%s','now')*1000,
   'seedhash0000000000000000000000000000000000000000000000000000002'),
  ('s_seed000000000000000003', 'seed', 'https://example.com/fb-reels-reach',
   'Facebook Reels reach doubled for pages under 10k followers',
   '{"seed":true}', 'facebook reels reach', 3.1, strftime('%s','now')*1000,
   'seedhash0000000000000000000000000000000000000000000000000000003');
