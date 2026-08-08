import { alert } from '../../../shared/alert';
import { dailyBudgetUsd, spendToday } from '../../../shared/budget';
import { log } from '../../../shared/log';
import { pickWinner, type ArmStat } from '../../../shared/stats';
import { utcDay } from '../../../shared/util';
import type { Env } from '../../../shared/types';

/**
 * Weekly digest: a plain-English performance recap pushed to every configured
 * alert channel (ntfy + Slack/Discord/webhook). Runs from the pulse cron once a
 * week (Monday, UTC) with a KV guard so it fires at most once per day regardless
 * of how many times the hourly cron ticks.
 */

export interface DigestData {
  window: string;
  postedLast7: number;
  qualifiedLeadsLast7: number;
  topPost: { hook: string; score: number; platform: string } | null;
  winners: { dimension: string; arm: string; mean: number; significant: boolean }[];
  anomaliesLast7: number;
  spendLast7: number;
  budget: number;
}

export async function buildDigest(env: Env, now = Date.now()): Promise<DigestData> {
  const since = now - 7 * 86400_000;

  const postedLast7 = (await env.DB.prepare("SELECT COUNT(*) AS c FROM posts WHERE status='posted' AND posted_at >= ?").bind(since).first<{ c: number }>())?.c ?? 0;
  const qualifiedLeadsLast7 = (await env.DB.prepare("SELECT COUNT(*) AS c FROM leads WHERE status='qualified' AND enriched_at >= ?").bind(since).first<{ c: number }>())?.c ?? 0;
  const anomaliesLast7 = (await env.DB.prepare('SELECT COUNT(*) AS c FROM anomalies WHERE created_at >= ?').bind(since).first<{ c: number }>())?.c ?? 0;

  const top = await env.DB.prepare(
    `SELECT d.hook AS hook, p.platform AS platform, m.engagement_score AS score
     FROM metrics m JOIN posts p ON p.id = m.post_id JOIN drafts d ON d.id = p.draft_id
     WHERE m.t_offset = 24 AND m.captured_at >= ?
     ORDER BY m.engagement_score DESC LIMIT 1`
  )
    .bind(since)
    .first<{ hook: string; platform: string; score: number }>();

  const beliefs = await env.DB.prepare('SELECT dimension, arm, n, mean, stderr FROM learnings').all<ArmStat>();
  const byDim = new Map<string, ArmStat[]>();
  for (const r of beliefs.results ?? []) {
    const list = byDim.get(r.dimension) ?? [];
    list.push(r);
    byDim.set(r.dimension, list);
  }
  const winners = [...byDim.entries()]
    .map(([dim, arms]) => pickWinner(dim, arms))
    .filter((w) => w.best)
    .map((w) => ({ dimension: w.dimension, arm: w.best!.arm, mean: w.best!.mean, significant: w.significant }));

  // spend over the last 7 UTC days
  let spendLast7 = 0;
  for (let i = 0; i < 7; i++) {
    const raw = await env.CONFIG.get(`spend:${utcDay(now - i * 86400_000)}`);
    if (raw) spendLast7 += Number(raw);
  }

  return {
    window: `${utcDay(since)}..${utcDay(now)}`,
    postedLast7,
    qualifiedLeadsLast7,
    topPost: top ? { hook: top.hook, score: top.score, platform: top.platform } : null,
    winners,
    anomaliesLast7,
    spendLast7: Number(spendLast7.toFixed(2)),
    budget: dailyBudgetUsd(env),
  };
}

export function formatDigest(d: DigestData): { title: string; message: string; fields: Record<string, string | number> } {
  const winnerLine = d.winners.length
    ? d.winners.map((w) => `${w.dimension}=${w.arm}${w.significant ? '✓' : '~'}`).join(', ')
    : 'still learning';
  const top = d.topPost ? `"${d.topPost.hook}" (${d.topPost.platform}, ${d.topPost.score.toFixed(2)})` : 'none yet';
  const message = [
    `Weekly recap (${d.window})`,
    `Posted: ${d.postedLast7} · Qualified leads: ${d.qualifiedLeadsLast7} · Anomalies: ${d.anomaliesLast7}`,
    `Top post: ${top}`,
    `Current playbook: ${winnerLine}`,
    `Spend (7d): $${d.spendLast7.toFixed(2)}`,
  ].join('\n');
  return {
    title: 'content-engine: weekly digest',
    message,
    fields: {
      posted: d.postedLast7,
      qualified_leads: d.qualifiedLeadsLast7,
      anomalies: d.anomaliesLast7,
      spend_7d: `$${d.spendLast7.toFixed(2)}`,
    },
  };
}

export async function sendDigest(env: Env, now = Date.now()): Promise<DigestData> {
  const data = await buildDigest(env, now);
  const { title, message, fields } = formatDigest(data);
  await alert(env, title, message, { fields });
  return data;
}

/**
 * Fire the weekly digest at most once per day, and only on Mondays (UTC).
 * Idempotent via a KV day-guard so repeated hourly cron ticks don't re-send.
 */
export async function maybeSendDigest(env: Env, now = Date.now()): Promise<boolean> {
  const forced = (await env.CONFIG.get('cfg:digest_force')) === 'on';
  const isMonday = new Date(now).getUTCDay() === 1;
  if (!forced && !isMonday) return false;
  const guardKey = `digest_sent:${utcDay(now)}`;
  if (await env.CONFIG.get(guardKey)) return false;
  await env.CONFIG.put(guardKey, '1', { expirationTtl: 86400 * 2 });
  await sendDigest(env, now);
  log({ lvl: 'info', stage: 'pulse.digest', note: 'weekly digest sent' });
  return true;
}
