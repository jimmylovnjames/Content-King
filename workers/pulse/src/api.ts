import { dailyBudgetUsd, spendToday } from '../../../shared/budget';
import { pickWinner, type ArmStat, type Winner } from '../../../shared/stats';
import { utcDay } from '../../../shared/util';
import type { Env } from '../../../shared/types';

/**
 * Read-only analytics JSON API on the pulse worker. Same data the dashboard
 * renders, but machine-readable for external dashboards, cron reports, or a
 * spreadsheet pull. All endpoints are GET and safe to cache.
 */

function json(data: unknown): Response {
  return Response.json(data, { headers: { 'cache-control': 'no-store' } });
}

async function armsByDimension(env: Env): Promise<Map<string, ArmStat[]>> {
  const rows = await env.DB.prepare('SELECT dimension, arm, n, mean, stderr FROM learnings').all<ArmStat>();
  const byDim = new Map<string, ArmStat[]>();
  for (const r of rows.results ?? []) {
    const list = byDim.get(r.dimension) ?? [];
    list.push(r);
    byDim.set(r.dimension, list);
  }
  return byDim;
}

export async function winners(env: Env): Promise<Winner[]> {
  const byDim = await armsByDimension(env);
  return [...byDim.entries()].map(([dim, arms]) => pickWinner(dim, arms)).sort((a, b) => a.dimension.localeCompare(b.dimension));
}

export async function apiLeaderboard(env: Env): Promise<Response> {
  const byDim = await armsByDimension(env);
  const out = [...byDim.entries()]
    .map(([dimension, arms]) => {
      const w = pickWinner(dimension, arms);
      return {
        dimension,
        significant: w.significant,
        p: w.p,
        arms: [...arms].sort((a, b) => b.mean - a.mean).map((a) => ({ arm: a.arm, n: a.n, mean: a.mean, stderr: a.stderr })),
      };
    })
    .sort((a, b) => a.dimension.localeCompare(b.dimension));
  return json({ leaderboard: out });
}

export async function apiFunnel(env: Env): Promise<Response> {
  const one = async (sql: string): Promise<number> => (await env.DB.prepare(sql).first<{ c: number }>())?.c ?? 0;
  const funnel = {
    signals: await one('SELECT COUNT(*) AS c FROM signals'),
    signals_echo: await one("SELECT COUNT(*) AS c FROM signals WHERE origin LIKE 'echo:%'"),
    drafts: await one('SELECT COUNT(*) AS c FROM drafts'),
    assets: await one('SELECT COUNT(*) AS c FROM assets'),
    posts_total: await one('SELECT COUNT(*) AS c FROM posts'),
    posts_pending_review: await one("SELECT COUNT(*) AS c FROM posts WHERE status='pending_review'"),
    posts_scheduled: await one("SELECT COUNT(*) AS c FROM posts WHERE status='scheduled'"),
    posts_posted: await one("SELECT COUNT(*) AS c FROM posts WHERE status='posted'"),
    posts_failed: await one("SELECT COUNT(*) AS c FROM posts WHERE status='failed'"),
    metrics: await one('SELECT COUNT(*) AS c FROM metrics'),
    engagers: await one('SELECT COUNT(*) AS c FROM engagers'),
    leads: await one('SELECT COUNT(*) AS c FROM leads'),
    leads_qualified: await one("SELECT COUNT(*) AS c FROM leads WHERE status='qualified'"),
    comments: await one('SELECT COUNT(*) AS c FROM comments'),
    replies: await one('SELECT COUNT(*) AS c FROM replies'),
    anomalies: await one('SELECT COUNT(*) AS c FROM anomalies'),
  };
  return json({ funnel });
}

/**
 * Per-product marketing performance: how many posts each product got, how
 * they scored at 24h, and the raw engagement totals — the "is this product
 * pulling its weight on Facebook?" view for Jimmy James mode.
 */
export async function apiProducts(env: Env): Promise<Response> {
  const rows = await env.DB.prepare(
    `SELECT pr.id, pr.name, pr.status, pr.priority,
            COUNT(DISTINCT p.id) AS posts_total,
            COUNT(DISTINCT CASE WHEN p.status='posted' THEN p.id END) AS posts_posted,
            AVG(CASE WHEN m.t_offset=24 THEN m.engagement_score END) AS avg24,
            SUM(CASE WHEN m.t_offset=24 THEN m.impressions ELSE 0 END) AS impressions24,
            SUM(CASE WHEN m.t_offset=24 THEN m.likes ELSE 0 END) AS likes24,
            SUM(CASE WHEN m.t_offset=24 THEN m.comments ELSE 0 END) AS comments24,
            SUM(CASE WHEN m.t_offset=24 THEN m.shares ELSE 0 END) AS shares24
     FROM products pr
     LEFT JOIN posts p ON p.product_id = pr.id
     LEFT JOIN metrics m ON m.post_id = p.id
     GROUP BY pr.id
     ORDER BY pr.priority DESC, pr.name ASC`
  ).all();
  return json({ products: rows.results ?? [] });
}

export async function apiSpend(env: Env, now = Date.now()): Promise<Response> {
  const days: { day: string; usd: number }[] = [];
  for (let i = 6; i >= 0; i--) {
    const day = utcDay(now - i * 86400_000);
    const raw = await env.CONFIG.get(`spend:${day}`);
    days.push({ day, usd: raw ? Number(raw) : 0 });
  }
  return json({ budget: dailyBudgetUsd(env), spentToday: await spendToday(env, now), last7: days });
}

export async function apiSummary(env: Env, now = Date.now()): Promise<Response> {
  const one = async (sql: string): Promise<number> => (await env.DB.prepare(sql).first<{ c: number }>())?.c ?? 0;
  const avg =
    (await env.DB.prepare("SELECT AVG(engagement_score) AS a FROM metrics WHERE t_offset=24").first<{ a: number | null }>())?.a ?? 0;
  const w = await winners(env);
  const recentAnomalies = await env.DB.prepare(
    'SELECT post_id, platform, kind, ratio, detail, created_at FROM anomalies ORDER BY created_at DESC LIMIT 5'
  ).all();
  return json({
    version: env.VERSION ?? 'dev',
    ts: now,
    posts: {
      pending_review: await one("SELECT COUNT(*) AS c FROM posts WHERE status='pending_review'"),
      posted: await one("SELECT COUNT(*) AS c FROM posts WHERE status='posted'"),
    },
    avg24h: Number(avg || 0),
    leads: await one('SELECT COUNT(*) AS c FROM leads'),
    leads_qualified: await one("SELECT COUNT(*) AS c FROM leads WHERE status='qualified'"),
    replies_pending: await one("SELECT COUNT(*) AS c FROM replies WHERE status='pending_review'"),
    spend_today: await spendToday(env, now),
    budget: dailyBudgetUsd(env),
    winners: w.filter((x) => x.best).map((x) => ({ dimension: x.dimension, arm: x.best!.arm, mean: x.best!.mean, n: x.best!.n, significant: x.significant })),
    anomalies: recentAnomalies.results ?? [],
  });
}
