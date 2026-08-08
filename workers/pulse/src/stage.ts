import { engagementScore } from '../../../shared/engagement';
import { getWeights } from '../../../shared/kvconfig';
import { log } from '../../../shared/log';
import { getAdapter } from '../../../shared/platforms';
import { detId } from '../../../shared/util';
import type { Env, PostRow } from '../../../shared/types';
import { maybeEcho } from './echo';
import { detectAnomaly } from './sentinel';

/**
 * pulse: snapshot metrics at fixed offsets (t+1h/6h/24h/72h) so posts are
 * comparable, compute one engagement_score per snapshot (weights in KV),
 * then refresh the `learnings` running mean/stderr per (dimension, arm).
 */

export const OFFSETS_H = [1, 6, 24, 72] as const;

/** The offset used as the experiment outcome. 24h balances signal vs. latency. */
const OUTCOME_OFFSET_H = 24;

export interface PulseResult {
  snapshots: number;
  outcomes: number;
}

export async function runPulse(env: Env, now = Date.now()): Promise<PulseResult> {
  const weights = await getWeights(env);
  const posts = await env.DB.prepare("SELECT * FROM posts WHERE status='posted' AND posted_at IS NOT NULL").all<PostRow>();
  let snapshots = 0;
  let outcomes = 0;

  for (const post of posts.results ?? []) {
    const adapter = getAdapter(env, post.platform);
    for (const offset of OFFSETS_H) {
      const dueAt = (post.posted_at ?? 0) + offset * 3_600_000;
      if (now < dueAt) continue;
      const exists = await env.DB.prepare('SELECT 1 AS x FROM metrics WHERE post_id = ? AND t_offset = ?')
        .bind(post.id, offset)
        .first();
      if (exists) continue;

      try {
        const m = await adapter.fetchMetrics(env, post, offset);
        const score = engagementScore(m, weights);
        const res = await env.DB.prepare(
          `INSERT OR IGNORE INTO metrics
             (id, post_id, t_offset, impressions, views, likes, comments, shares, saves, ctr, watch_pct, engagement_score, captured_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`
        )
          .bind(
            await detId('m', `${post.id}:${offset}`),
            post.id,
            offset,
            m.impressions,
            m.views,
            m.likes,
            m.comments,
            m.shares,
            m.saves,
            m.ctr,
            m.watch_pct,
            score,
            now
          )
          .run();
        if (res.meta.changes > 0) {
          snapshots++;
          log({ lvl: 'info', stage: 'pulse.snapshot', entity_id: post.id, t_offset: offset, engagement_score: score });
        }
        if (offset === OUTCOME_OFFSET_H) {
          await env.DB.prepare("UPDATE experiments SET value = ?, outcome_metric = 'engagement_24h' WHERE post_id = ?")
            .bind(score, post.id)
            .run();
          outcomes++;
          // Premium/outside-the-square hooks — best-effort, never break the pulse.
          try {
            await detectAnomaly(env, post, score, now);
          } catch (e) {
            log({ lvl: 'warn', stage: 'pulse.sentinel', entity_id: post.id, err: String(e) });
          }
          try {
            await maybeEcho(env, post, score, now);
          } catch (e) {
            log({ lvl: 'warn', stage: 'pulse.echo', entity_id: post.id, err: String(e) });
          }
        }
      } catch (e) {
        log({ lvl: 'error', stage: 'pulse.snapshot', entity_id: post.id, t_offset: offset, err: String(e) });
      }
    }
  }

  if (outcomes > 0) await updateLearnings(env, now);
  log({ lvl: 'info', stage: 'pulse.done', snapshots, outcomes });
  return { snapshots, outcomes };
}

/** Recompute running mean + standard error per (dimension, arm) from experiments. */
export async function updateLearnings(env: Env, now = Date.now()): Promise<number> {
  const agg = await env.DB.prepare(
    `SELECT dimension, arm, COUNT(*) AS n, AVG(value) AS mean, AVG(value*value) - AVG(value)*AVG(value) AS variance
     FROM experiments WHERE value IS NOT NULL GROUP BY dimension, arm`
  ).all<{ dimension: string; arm: string; n: number; mean: number; variance: number }>();

  let updated = 0;
  for (const row of agg.results ?? []) {
    const stderr = Math.sqrt(Math.max(row.variance, 0) / row.n);
    await env.DB.prepare(
      `INSERT INTO learnings (id, dimension, arm, n, mean, stderr, updated_at) VALUES (?,?,?,?,?,?,?)
       ON CONFLICT(dimension, arm) DO UPDATE SET n=excluded.n, mean=excluded.mean, stderr=excluded.stderr, updated_at=excluded.updated_at`
    )
      .bind(await detId('l', `${row.dimension}:${row.arm}`), row.dimension, row.arm, row.n, row.mean, stderr, now)
      .run();
    updated++;
  }
  log({ lvl: 'info', stage: 'pulse.learnings', updated });
  return updated;
}
