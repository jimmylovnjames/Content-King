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

// Autonomous-mode defaults: loose, but still throttled enough to stay under
// platform API rate limits (this protects the account, not the content).
// Set any numbers you want via cfg:rate:<platform> in KV — no redeploy.
export const DEFAULT_RATE: Record<Platform, RateConfig> = {
  facebook: { perHour: 10, perDay: 48, minSpacingMs: 5 * 60_000, jitterMs: 2 * 60_000 },
  tiktok: { perHour: 6, perDay: 24, minSpacingMs: 10 * 60_000, jitterMs: 5 * 60_000 },
};

export async function getWeights(env: Env): Promise<EngagementWeights> {
  const raw = await env.CONFIG.get('cfg:weights', 'json');
  return { ...DEFAULT_WEIGHTS, ...((raw as Partial<EngagementWeights>) ?? {}) };
}

export async function getVelocityFloor(env: Env): Promise<number> {
  const raw = await env.CONFIG.get('cfg:velocity_floor');
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) ? n : 0; // autonomous default: everything flows; raise via KV to filter
}

/** Human gate on publish. Autonomous default: OFF. Set cfg:review_mode:<p> = "on" to enable. */
export async function isReviewMode(env: Env, platform: Platform): Promise<boolean> {
  const raw = await env.CONFIG.get(`cfg:review_mode:${platform}`);
  return raw === 'on';
}

export async function getRateConfig(env: Env, platform: Platform): Promise<RateConfig> {
  const raw = await env.CONFIG.get(`cfg:rate:${platform}`, 'json');
  return { ...DEFAULT_RATE[platform], ...((raw as Partial<RateConfig>) ?? {}) };
}

// ---- automated engagement responses ----

// Autonomous-mode reply budgets: enough headroom to answer every comment on a
// busy day while staying under API rate limits. Tune via cfg:reply_rate:<p>.
export const DEFAULT_REPLY_RATE: Record<Platform, RateConfig> = {
  facebook: { perHour: 60, perDay: 500, minSpacingMs: 10_000, jitterMs: 10_000 },
  tiktok: { perHour: 30, perDay: 200, minSpacingMs: 20_000, jitterMs: 15_000 },
};

export async function getReplyRateConfig(env: Env, platform: Platform): Promise<RateConfig> {
  const raw = await env.CONFIG.get(`cfg:reply_rate:${platform}`, 'json');
  return { ...DEFAULT_REPLY_RATE[platform], ...((raw as Partial<RateConfig>) ?? {}) };
}

/** Human gate on auto-replies. Autonomous default: OFF. Set cfg:reply_mode:<p> = "on" to enable. */
export async function isReplyReviewMode(env: Env, platform: Platform): Promise<boolean> {
  const raw = await env.CONFIG.get(`cfg:reply_mode:${platform}`);
  return raw === 'on';
}

/**
 * Spam/hostile comment filter for auto-replies. Autonomous default: OFF
 * (reply to everything). Set cfg:reply_filter = "on" to skip spam + hostile.
 * Own comments are always skipped regardless — replying to ourselves would loop.
 */
export async function isReplyFilterOn(env: Env): Promise<boolean> {
  const raw = await env.CONFIG.get('cfg:reply_filter');
  return raw === 'on';
}

/**
 * Copy-paste studio mode. Default ON: dispatch never API-publishes;
 * drafts land as pending_review for Jimmy to copy from the studio.
 * Set COPY_PASTE_MODE=0 or cfg:copy_paste=off to re-enable API posting.
 * Jimmy James mode wins over everything: the whole point of that switch is
 * "post to my page as me", so copy-paste is force-disabled while it's on.
 */
export async function isCopyPasteMode(env: Env): Promise<boolean> {
  if (await isJimmyJamesMode(env)) return false;
  const kv = await env.CONFIG.get('cfg:copy_paste');
  if (kv === 'off') return false;
  if (kv === 'on') return true;
  return env.COPY_PASTE_MODE !== '0';
}

/**
 * Autonomous engagement replies: may engage API-send replies on its own?
 *
 * This is deliberately independent of the publish path. Answering comments on
 * posts that are already live is a much smaller commitment than letting the
 * engine publish new posts, so the two switches are separate: you can keep
 * drafting posts for the studio copy queue while replies go out by themselves.
 *
 * Resolution order (most specific wins):
 *   1. cfg:auto_engage = "on" | "off"  — explicit, and beats everything below,
 *      so "off" is a kill switch for replies alone without unwinding any
 *      other mode.
 *   2. AUTO_ENGAGE = "1"               — deploy-time default.
 *   3. Jimmy James mode                — implies auto-replies by definition.
 *   4. Back-compat fallback: replies follow the publish path — API-publish
 *      mode sends them, copy-paste mode holds them for the studio inbox.
 *
 * Turning this on does NOT bypass the other reply guards: cfg:reply_mode:<p>
 * still holds replies for review, cfg:reply_filter still drops spam/hostile,
 * cfg:paused still stops the worker, and every send still needs a
 * RateGovernorDO slot.
 */
export async function isAutoEngageOn(env: Env): Promise<boolean> {
  const kv = await env.CONFIG.get('cfg:auto_engage');
  if (kv === 'on') return true;
  if (kv === 'off') return false;
  if (env.AUTO_ENGAGE === '1') return true;
  if (await isJimmyJamesMode(env)) return true;
  return !(await isCopyPasteMode(env));
}

// ---- Jimmy James mode ----

/**
 * Jimmy James mode: one switch that runs the engine as Jimmy on his own
 * Facebook page — API-publish as him (copy-paste off), auto-send replies to
 * keep up with engagement, and actively market the product catalogue.
 * Review gates (cfg:review_mode / cfg:reply_mode) are still honoured so
 * Sentinel auto-protect keeps working. Toggle from the studio overview or:
 *   wrangler kv key put --binding CONFIG "cfg:jimmy_james" "on"
 */
export async function isJimmyJamesMode(env: Env): Promise<boolean> {
  const kv = await env.CONFIG.get('cfg:jimmy_james');
  if (kv === 'on') return true;
  if (kv === 'off') return false;
  return env.JIMMY_JAMES_MODE === '1';
}

/**
 * Product pitching: should forge weave products into new drafts?
 * Explicit cfg:product_pitch wins; otherwise it follows Jimmy James mode
 * (so copy-paste users can still get product posts by setting it to "on").
 */
export async function isProductPitchOn(env: Env): Promise<boolean> {
  const kv = await env.CONFIG.get('cfg:product_pitch');
  if (kv === 'on') return true;
  if (kv === 'off') return false;
  return isJimmyJamesMode(env);
}

/** Share of drafts that market a product (0..1). Default: roughly one in three. */
export const DEFAULT_PRODUCT_RATIO = 0.34;

export async function getProductRatio(env: Env): Promise<number> {
  const raw = await env.CONFIG.get('cfg:product_ratio');
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n >= 0 && n <= 1 ? n : DEFAULT_PRODUCT_RATIO;
}
