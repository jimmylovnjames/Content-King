import { alert } from '../../../shared/alert';
import { log } from '../../../shared/log';
import { detId } from '../../../shared/util';
import type { Env, PostRow } from '../../../shared/types';

/**
 * Sentinel — shadowban / throttling detector.
 *
 * Platforms rarely tell you when they've quietly suppressed your reach; the
 * first symptom is a post that performs far below your own norm. Sentinel keeps
 * a rolling per-platform baseline of 24h engagement and flags any post that
 * lands dramatically below it (default: under 40% of baseline) once there's
 * enough history to trust the baseline. It records the anomaly, fires a
 * high-priority multi-channel alert, and can optionally auto-raise the review
 * gate so nothing else ships blind into a suppressed account.
 *
 * Tunables (KV, no redeploy):
 *   cfg:sentinel               "off" to disable (default on)
 *   cfg:sentinel_factor        anomaly if observed/baseline < factor (default 0.4)
 *   cfg:sentinel_min           min baseline samples before trusting it (default 5)
 *   cfg:sentinel_autoprotect   "on" => auto-enable cfg:review_mode:<platform>
 */

const OUTCOME_OFFSET_H = 24;
const DEFAULT_FACTOR = 0.4;
const DEFAULT_MIN_SAMPLES = 5;
export const ANOMALY_KIND = 'shadowban_suspected';

async function num(env: Env, key: string, fallback: number): Promise<number> {
  const raw = await env.CONFIG.get(key);
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

export async function detectAnomaly(env: Env, post: PostRow, score: number, now = Date.now()): Promise<boolean> {
  if ((await env.CONFIG.get('cfg:sentinel')) === 'off') return false;
  const factor = await num(env, 'cfg:sentinel_factor', DEFAULT_FACTOR);
  const minSamples = await num(env, 'cfg:sentinel_min', DEFAULT_MIN_SAMPLES);

  const row = await env.DB.prepare(
    `SELECT AVG(m.engagement_score) AS mean, COUNT(*) AS n
     FROM metrics m JOIN posts p ON p.id = m.post_id
     WHERE m.t_offset = ? AND p.platform = ? AND m.post_id != ?`
  )
    .bind(OUTCOME_OFFSET_H, post.platform, post.id)
    .first<{ mean: number | null; n: number }>();

  const n = row?.n ?? 0;
  const baseline = row?.mean ?? 0;
  if (n < minSamples || !(baseline > 0)) return false;

  const ratio = score / baseline;
  if (ratio >= factor) return false;

  const id = await detId('an', `${post.id}:${ANOMALY_KIND}`);
  const detail = `24h engagement ${score.toFixed(3)} is ${(ratio * 100).toFixed(0)}% of the ${post.platform} baseline ${baseline.toFixed(3)} (n=${n}).`;
  const res = await env.DB.prepare(
    `INSERT OR IGNORE INTO anomalies (id, post_id, platform, kind, baseline, observed, ratio, detail, created_at)
     VALUES (?,?,?,?,?,?,?,?,?)`
  )
    .bind(id, post.id, post.platform, ANOMALY_KIND, baseline, score, ratio, detail, now)
    .run();

  if (res.meta.changes === 0) return false; // already flagged

  await alert(env, 'content-engine: possible shadowban', detail, {
    priority: 'high',
    fields: { post: post.id, platform: post.platform, observed: score.toFixed(3), baseline: baseline.toFixed(3), ratio: ratio.toFixed(2) },
  });
  if ((await env.CONFIG.get('cfg:sentinel_autoprotect')) === 'on') {
    await env.CONFIG.put(`cfg:review_mode:${post.platform}`, 'on');
    log({ lvl: 'warn', stage: 'pulse.sentinel', entity_id: post.id, note: 'auto-enabled review_mode', platform: post.platform });
  }
  log({ lvl: 'warn', stage: 'pulse.sentinel', entity_id: post.id, ratio, baseline, n });
  return true;
}
