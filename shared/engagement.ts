import type { EngagementWeights } from './kvconfig';
import type { MetricsSnapshot } from './types';

/**
 * Single engagement score per post snapshot:
 * weighted (saves + shares) > comments > likes, normalised by impressions,
 * plus watch-through where available. Weights live in KV (cfg:weights).
 * Scaled so typical values land in ~[0, 1] for bandit stability.
 */
export function engagementScore(m: MetricsSnapshot, w: EngagementWeights): number {
  const impressions = Math.max(m.impressions, 1);
  const weighted = w.saves * m.saves + w.shares * m.shares + w.comments * m.comments + w.likes * m.likes;
  const rate = weighted / impressions;
  const watch = m.watch_pct > 0 ? (w.watch * m.watch_pct) / 100 : 0;
  // 10x: a post where 1% of viewers save it scores ~0.4 before watch bonus.
  return Number((rate * 10 + watch).toFixed(4));
}
