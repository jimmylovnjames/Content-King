import { dailyBudgetUsd, spendToday } from '../../../shared/budget';
import type { CampaignRow, Env } from '../../../shared/types';

export async function stats(env: Env) {
  const ready = (await env.DB.prepare("SELECT COUNT(*) AS c FROM posts WHERE status='pending_review'").first<{ c: number }>())?.c ?? 0;
  const posted = (await env.DB.prepare("SELECT COUNT(*) AS c FROM posts WHERE status='posted'").first<{ c: number }>())?.c ?? 0;
  const replies = (await env.DB.prepare("SELECT COUNT(*) AS c FROM replies WHERE status='pending_review'").first<{ c: number }>())?.c ?? 0;
  const leads = (await env.DB.prepare('SELECT COUNT(*) AS c FROM leads').first<{ c: number }>())?.c ?? 0;
  const campaigns = (await env.DB.prepare("SELECT COUNT(*) AS c FROM campaigns WHERE status='active'").first<{ c: number }>())?.c ?? 0;
  const avg =
    (
      await env.DB.prepare(
        `SELECT AVG(engagement_score) AS a FROM metrics WHERE t_offset=24 AND post_id IN (SELECT id FROM posts WHERE status='posted')`
      ).first<{ a: number | null }>()
    )?.a ?? 0;
  return {
    ready,
    posted,
    replies,
    leads,
    campaigns,
    avg24: Number(avg || 0),
    spend: await spendToday(env),
    budget: dailyBudgetUsd(env),
  };
}

export async function copyQueue(env: Env) {
  return env.DB.prepare(
    `SELECT p.id AS post_id, p.platform, p.scheduled_at, p.campaign_id, d.hook, d.body, d.cta, d.angle, d.dimension, d.arm,
            a.r2_key, a.kind, c.name AS campaign_name
     FROM posts p
     JOIN drafts d ON d.id = p.draft_id
     LEFT JOIN assets a ON a.draft_id = d.id
     LEFT JOIN campaigns c ON c.id = COALESCE(p.campaign_id, d.campaign_id)
     WHERE p.status = 'pending_review'
     ORDER BY p.scheduled_at ASC
     LIMIT 40`
  ).all();
}

export async function campaigns(env: Env) {
  return env.DB.prepare('SELECT * FROM campaigns ORDER BY status ASC, updated_at DESC').all<CampaignRow>();
}

export async function beliefs(env: Env) {
  return env.DB.prepare('SELECT dimension, arm, n, mean, stderr FROM learnings ORDER BY dimension, mean DESC').all();
}

export async function recentPosted(env: Env) {
  return env.DB.prepare(
    `SELECT p.id, p.platform, p.posted_at, p.permalink, d.hook, d.angle,
            (SELECT m.engagement_score FROM metrics m WHERE m.post_id=p.id AND m.t_offset=24) AS score24,
            (SELECT m.likes FROM metrics m WHERE m.post_id=p.id ORDER BY t_offset DESC LIMIT 1) AS likes,
            (SELECT m.comments FROM metrics m WHERE m.post_id=p.id ORDER BY t_offset DESC LIMIT 1) AS comments,
            (SELECT m.shares FROM metrics m WHERE m.post_id=p.id ORDER BY t_offset DESC LIMIT 1) AS shares
     FROM posts p JOIN drafts d ON d.id=p.draft_id
     WHERE p.status='posted'
     ORDER BY p.posted_at DESC LIMIT 25`
  ).all();
}

export async function replyInbox(env: Env) {
  return env.DB.prepare(
    `SELECT r.id AS reply_id, r.text AS reply_text, r.status, r.source, r.suggested_by,
            c.text AS comment_text, c.author_handle, c.classification, c.platform,
            d.hook AS post_hook, p.id AS post_id
     FROM replies r
     JOIN comments c ON c.id = r.comment_id
     JOIN posts p ON p.id = r.post_id
     JOIN drafts d ON d.id = p.draft_id
     WHERE r.status IN ('pending_review','scheduled')
     ORDER BY r.created_at DESC LIMIT 50`
  ).all();
}

export function insightsFromBeliefs(rows: { dimension: string; arm: string; n: number; mean: number }[]): string[] {
  const out: string[] = [];
  const byDim = new Map<string, typeof rows>();
  for (const r of rows) {
    const list = byDim.get(r.dimension) ?? [];
    list.push(r);
    byDim.set(r.dimension, list);
  }
  for (const [dim, list] of byDim) {
    const ranked = [...list].filter((x) => x.n >= 2).sort((a, b) => b.mean - a.mean);
    if (ranked[0] && ranked[1] && ranked[0].mean > ranked[1].mean * 1.08) {
      out.push(`Lean into ${dim}=${ranked[0].arm} (mean ${ranked[0].mean.toFixed(2)} vs ${ranked[1].arm}).`);
    } else if (ranked[0]) {
      out.push(`${dim}: early signal for ${ranked[0].arm}, but keep exploring — sample still thin.`);
    }
  }
  if (!out.length) out.push('Not enough 24h outcomes yet — keep shipping variants so the loop can learn.');
  return out.slice(0, 5);
}
