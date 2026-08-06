import type { Env, Platform } from './types';

/**
 * Hot config living in KV so it can be tuned without redeploying.
 * Keys:
 *   cfg:weights            engagement score weights
 *   cfg:velocity_floor     minimum velocity for a signal to enter the pipeline
 *   cfg:review_mode:<p>    "on" | "off"  (default on — human gate on publish)
 *   cfg:rate:<platform>    posting budget for the RateGovernorDO
 *   spend:<yyyy-mm-dd>     accumulated USD spend for the day
 */

export interface EngagementWeights {
  saves: number;
  shares: number;
  comments: number;
  likes: number;
  watch: number;
}

export const DEFAULT_WEIGHTS: EngagementWeights = { saves: 4, shares: 4, comments: 2, likes: 1, watch: 2 };

export interface RateConfig {
  perHour: number;
  perDay: number;
  minSpacingMs: number;
  jitterMs: number;
}

// ASSUMPTION: conservative defaults well inside published platform limits.
export const DEFAULT_RATE: Record<Platform, RateConfig> = {
  facebook: { perHour: 2, perDay: 8, minSpacingMs: 20 * 60_000, jitterMs: 5 * 60_000 },
  tiktok: { perHour: 1, perDay: 4, minSpacingMs: 60 * 60_000, jitterMs: 10 * 60_000 },
};

export async function getWeights(env: Env): Promise<EngagementWeights> {
  const raw = await env.CONFIG.get('cfg:weights', 'json');
  return { ...DEFAULT_WEIGHTS, ...((raw as Partial<EngagementWeights>) ?? {}) };
}

export async function getVelocityFloor(env: Env): Promise<number> {
  const raw = await env.CONFIG.get('cfg:velocity_floor');
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) ? n : 1; // ASSUMPTION: default floor of 1 mention/hour delta
}

export async function isReviewMode(env: Env, platform: Platform): Promise<boolean> {
  const raw = await env.CONFIG.get(`cfg:review_mode:${platform}`);
  return raw !== 'off'; // default ON
}

export async function getRateConfig(env: Env, platform: Platform): Promise<RateConfig> {
  const raw = await env.CONFIG.get(`cfg:rate:${platform}`, 'json');
  return { ...DEFAULT_RATE[platform], ...((raw as Partial<RateConfig>) ?? {}) };
}

// ---- automated engagement responses ----

// ASSUMPTION: replies can be more frequent than posts, but still governed —
// a page that answers 20 comments/hour looks human; 200 does not.
export const DEFAULT_REPLY_RATE: Record<Platform, RateConfig> = {
  facebook: { perHour: 20, perDay: 100, minSpacingMs: 45_000, jitterMs: 30_000 },
  tiktok: { perHour: 10, perDay: 50, minSpacingMs: 90_000, jitterMs: 60_000 },
};

export async function getReplyRateConfig(env: Env, platform: Platform): Promise<RateConfig> {
  const raw = await env.CONFIG.get(`cfg:reply_rate:${platform}`, 'json');
  return { ...DEFAULT_REPLY_RATE[platform], ...((raw as Partial<RateConfig>) ?? {}) };
}

/** Human gate on auto-replies, default ON (same philosophy as post review). */
export async function isReplyReviewMode(env: Env, platform: Platform): Promise<boolean> {
  const raw = await env.CONFIG.get(`cfg:reply_mode:${platform}`);
  return raw !== 'off';
}
