import { isAutoEngageOn, isCopyPasteMode, isJimmyJamesMode } from './kvconfig';
import { isMock, platformsFor, type Env, type Platform } from './types';

/**
 * Deployment readiness check. Answers "is this worker safe to run for real?"
 * WITHOUT ever exposing secret values — every check reports only a boolean
 * presence + a short reason. Surface it at GET /preflight on each worker and
 * gate deploys on it (see scripts/preflight.sh).
 *
 * Crucially it is COPY-PASTE aware: the product default (COPY_PASTE_MODE=on)
 * publishes nothing via API, so Facebook / TikTok / MEDIA_PUBLIC_BASE are NOT
 * required — the studio only needs Cloudflare + (recommended) STUDIO_TOKEN.
 */

export type WorkerName = 'scout' | 'forge' | 'render' | 'dispatch' | 'pulse' | 'harvest' | 'engage' | 'studio';
export const WORKER_NAMES: WorkerName[] = ['scout', 'forge', 'render', 'dispatch', 'pulse', 'harvest', 'engage', 'studio'];

export interface Check {
  name: string;
  ok: boolean;
  required: boolean;
  detail: string;
}

export interface PreflightReport {
  worker: WorkerName;
  version: string;
  mock: boolean;
  copyPaste: boolean;
  /** Jimmy James mode forces copy-paste off, so FB secrets become required. */
  jimmyJames: boolean;
  /** Autonomous replies. On + copy-paste means engage still needs FB secrets. */
  autoEngage: boolean;
  ready: boolean;
  platforms: Platform[];
  checks: Check[];
  missing: string[]; // names of failing REQUIRED checks
}

function present(env: Env, key: keyof Env): boolean {
  const v = env[key];
  return typeof v === 'string' && v.length > 0;
}

function req(env: Env, key: keyof Env, required: boolean): Check {
  const ok = present(env, key);
  return { name: String(key), ok, required, detail: ok ? 'present' : required ? 'MISSING (required)' : 'absent (optional)' };
}

export async function preflight(env: Env, worker: WorkerName): Promise<PreflightReport> {
  const mock = isMock(env);
  const copyPaste = await isCopyPasteMode(env);
  const jimmyJames = await isJimmyJamesMode(env);
  const autoEngage = await isAutoEngageOn(env);
  const platforms = platformsFor(env);
  const checks: Check[] = [];

  // Always-useful sanity checks.
  checks.push({
    name: 'PLATFORMS',
    ok: platforms.length > 0,
    required: true,
    detail: platforms.length ? platforms.join(',') : 'no active platforms',
  });
  const budget = Number(env.DAILY_BUDGET_USD ?? '10');
  checks.push({
    name: 'DAILY_BUDGET_USD',
    ok: Number.isFinite(budget) && budget > 0,
    required: true,
    detail: Number.isFinite(budget) && budget > 0 ? `$${budget}/day` : 'invalid',
  });

  if (!mock) {
    const fb = platforms.includes('facebook');
    const tt = platforms.includes('tiktok');

    // Drafting always needs an LLM in real mode.
    if (worker === 'forge') checks.push(req(env, 'OPENAI_API_KEY', true));
    // Engage can draft cloud replies OR receive local-LLM suggestions — so LLM is recommended, not required.
    if (worker === 'engage') checks.push(req(env, 'OPENAI_API_KEY', false));

    // API-publish credentials are only required when NOT in copy-paste mode.
    // engage is the exception: autonomous replies call the Graph API to send,
    // so it needs Facebook credentials whenever auto-engage is on, even though
    // posts themselves are still going out by copy-paste.
    const engageSends = worker === 'engage' && autoEngage;
    if (!copyPaste || engageSends) {
      const fbWorker = worker === 'dispatch' || worker === 'pulse' || worker === 'harvest' || worker === 'engage';
      if (fb && (fbWorker || engageSends)) {
        checks.push(req(env, 'FB_PAGE_ID', true));
        checks.push(req(env, 'FB_PAGE_ACCESS_TOKEN', true));
      }
    }
    if (!copyPaste) {
      if (tt && (worker === 'dispatch' || worker === 'pulse')) checks.push(req(env, 'TIKTOK_ACCESS_TOKEN', true));
      if (worker === 'dispatch') checks.push(req(env, 'MEDIA_PUBLIC_BASE', true));
    }

    // The studio is the control surface: protect it in production.
    if (worker === 'studio') checks.push(req(env, 'STUDIO_TOKEN', false));

    // Optional-but-recommended integrations (never block readiness).
    if (worker === 'harvest') {
      checks.push(req(env, 'ENRICH_API_KEY', false));
      checks.push(req(env, 'OUTBOUND_WEBHOOK_URL', false));
    }
    if (worker === 'dispatch' || worker === 'engage') checks.push(req(env, 'REVIEW_TOKEN', false));
    checks.push(req(env, 'NTFY_TOPIC', false));
    checks.push(req(env, 'ALERT_WEBHOOK_URL', false));
  }

  const missing = checks.filter((c) => c.required && !c.ok).map((c) => c.name);
  return {
    worker,
    version: env.VERSION ?? 'dev',
    mock,
    copyPaste,
    jimmyJames,
    autoEngage,
    ready: missing.length === 0,
    platforms,
    checks,
    missing,
  };
}
