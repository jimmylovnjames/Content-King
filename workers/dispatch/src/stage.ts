import { BRAND } from '../../../shared/brand';
import { alert } from '../../../shared/alert';
import { getRateConfig, isCopyPasteMode, isReviewMode } from '../../../shared/kvconfig';
import { log } from '../../../shared/log';
import { isPaused } from '../../../shared/ops';
import { getAdapter } from '../../../shared/platforms';
import { detId, seedFromString } from '../../../shared/util';
import { isMock, type AssetRow, type DraftRow, type Env, type PostRow } from '../../../shared/types';
import type { SlotResult } from './governor';

/**
 * dispatch: turns rendered drafts into posts.
 * COPY_PASTE_MODE (default ON): posts land as pending_review for the studio
 * copy queue — no API publish. When off, RateGovernorDO + platform APIs run.
 */

const MAX_ATTEMPTS = 3;
const BASE_BACKOFF_MS = 5 * 60_000; // 5min, 10min, 20min

export const ACCOUNT = BRAND.account;

// ---------- scheduling (queue consumer path) ----------

export type ScheduleOutcome = 'created' | 'exists' | 'missing';

export async function schedulePost(env: Env, draftId: string, now = Date.now()): Promise<ScheduleOutcome> {
  const draft = await env.DB.prepare('SELECT * FROM drafts WHERE id = ?').bind(draftId).first<DraftRow>();
  if (!draft) {
    log({ lvl: 'warn', stage: 'dispatch.schedule', entity_id: draftId, err: 'draft not found' });
    return 'missing';
  }
  const asset = await env.DB.prepare('SELECT * FROM assets WHERE draft_id = ? LIMIT 1').bind(draftId).first<AssetRow>();
  if (!asset) {
    log({ lvl: 'warn', stage: 'dispatch.schedule', entity_id: draftId, err: 'asset not ready' });
    return 'missing';
  }

  const copyPaste = await isCopyPasteMode(env);
  const review = copyPaste || (await isReviewMode(env, draft.platform));
  const status = review ? 'pending_review' : 'scheduled';
  const scheduledAt = nextOccurrence(draft.post_hour, draftId, now);
  const postId = await detId('p', draftId);
  const campaignId = draft.campaign_id ?? 'camp_jimmy_default';

  const res = await env.DB.prepare(
    `INSERT OR IGNORE INTO posts (id, draft_id, platform, account, status, scheduled_at, attempts, idempotency_key, campaign_id, product_id)
     VALUES (?,?,?,?,?,?,0,?,?,?)`
  )
    .bind(postId, draftId, draft.platform, ACCOUNT, status, scheduledAt, await detId('idem', draftId), campaignId, draft.product_id ?? null)
    .run();

  if (res.meta.changes > 0) {
    log({ lvl: 'info', stage: 'dispatch.schedule', entity_id: postId, status, scheduled_at: scheduledAt });
    return 'created';
  }
  return 'exists';
}

/** Next occurrence of the draft's posting hour (UTC) with a deterministic minute offset. */
function nextOccurrence(hourUtc: number, seedKey: string, now: number): number {
  const minute = seedFromString(seedKey) % 30; // deterministic anti-burst offset
  const d = new Date(now);
  d.setUTCHours(hourUtc, minute, 0, 0);
  if (d.getTime() <= now) d.setUTCDate(d.getUTCDate() + 1);
  return d.getTime();
}

// ---------- review gate ----------

export async function approvePost(env: Env, postId: string): Promise<boolean> {
  const res = await env.DB.prepare("UPDATE posts SET status='scheduled' WHERE id = ? AND status='pending_review'").bind(postId).run();
  return res.meta.changes > 0;
}

export async function rejectPost(env: Env, postId: string): Promise<boolean> {
  const res = await env.DB.prepare("UPDATE posts SET status='rejected' WHERE id = ? AND status='pending_review'").bind(postId).run();
  return res.meta.changes > 0;
}

// ---------- posting (cron path) ----------

export type AttemptOutcome = 'posted' | 'recovered' | 'deferred' | 'retry_scheduled' | 'failed' | 'skipped';

export async function dispatchDue(env: Env, now = Date.now()): Promise<Record<AttemptOutcome, number>> {
  const tally: Record<AttemptOutcome, number> = { posted: 0, recovered: 0, deferred: 0, retry_scheduled: 0, failed: 0, skipped: 0 };
  if (await isPaused(env)) {
    log({ lvl: 'warn', stage: 'dispatch.cron', err: 'paused', note: 'cfg:paused=on — publishing skipped' });
    return tally;
  }
  if (await isCopyPasteMode(env)) {
    log({ lvl: 'info', stage: 'dispatch.cron', err: 'copy_paste_mode', note: 'API publish skipped — use studio' });
    return tally;
  }
  const due = await env.DB.prepare("SELECT * FROM posts WHERE status='scheduled' AND scheduled_at <= ? ORDER BY scheduled_at LIMIT 10")
    .bind(now)
    .all<PostRow>();
  for (const post of due.results ?? []) {
    const outcome = await attemptPost(env, post, now);
    tally[outcome]++;
  }
  log({ lvl: 'info', stage: 'dispatch.cron', ...tally, due: due.results?.length ?? 0 });
  return tally;
}

async function acquireSlot(env: Env, post: PostRow, now: number): Promise<SlotResult> {
  const cfg = await getRateConfig(env, post.platform);
  const stub = env.RATE_GOVERNOR.get(env.RATE_GOVERNOR.idFromName(`${post.platform}:${post.account}`));
  const res = await stub.fetch('https://do/acquire', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ config: cfg, now }),
  });
  return (await res.json()) as SlotResult;
}

async function reportSlot(env: Env, post: PostRow, grantId: string, ok: boolean, now: number): Promise<void> {
  const stub = env.RATE_GOVERNOR.get(env.RATE_GOVERNOR.idFromName(`${post.platform}:${post.account}`));
  await stub.fetch('https://do/report', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ grantId, ok, now }),
  });
}

/** Failure modes where the platform may have accepted the post despite the error. */
function possiblyAlreadySucceeded(err: string): boolean {
  return /\[http 5\d\d\]|timeout|timed out|network|connection|ECONN|abort/i.test(err);
}

export async function attemptPost(env: Env, post: PostRow, now = Date.now()): Promise<AttemptOutcome> {
  const draft = await env.DB.prepare('SELECT * FROM drafts WHERE id = ?').bind(post.draft_id).first<DraftRow>();
  const asset = await env.DB.prepare('SELECT * FROM assets WHERE draft_id = ? LIMIT 1').bind(post.draft_id).first<AssetRow>();
  if (!draft || !asset) {
    log({ lvl: 'warn', stage: 'dispatch.post', entity_id: post.id, err: 'draft/asset missing' });
    return 'skipped';
  }

  // Single choke point: no slot, no post.
  const slot = await acquireSlot(env, post, now);
  if (!slot.granted) {
    await env.DB.prepare('UPDATE posts SET scheduled_at = ? WHERE id = ? AND status = ?')
      .bind(now + slot.retryAfterMs, post.id, 'scheduled')
      .run();
    log({ lvl: 'info', stage: 'dispatch.defer', entity_id: post.id, reason: slot.reason, retry_after_ms: slot.retryAfterMs });
    return 'deferred';
  }

  // Claim the row so concurrent crons can't double-post.
  const claim = await env.DB.prepare("UPDATE posts SET status='posting' WHERE id = ? AND status='scheduled'").bind(post.id).run();
  if (claim.meta.changes === 0) {
    await reportSlot(env, post, slot.grantId, false, now);
    return 'skipped';
  }

  const adapter = getAdapter(env, post.platform);
  const mediaUrl = isMock(env)
    ? `https://mock.local/media/${asset.r2_key}`
    : `${env.MEDIA_PUBLIC_BASE ?? ''}/${asset.r2_key}`;

  try {
    const result = await adapter.publish(env, post, draft, asset, mediaUrl);
    await markPosted(env, post, result.externalId, result.permalink, now);
    await reportSlot(env, post, slot.grantId, true, now);
    log({ lvl: 'info', stage: 'dispatch.posted', entity_id: post.id, external_id: result.externalId });
    return 'posted';
  } catch (e) {
    const err = String(e);
    await reportSlot(env, post, slot.grantId, false, now);

    // NEVER blind-retry an ambiguous failure: ask the platform first.
    if (possiblyAlreadySucceeded(err)) {
      try {
        const existing = await adapter.lookupExisting(env, post, draft);
        if (existing) {
          await markPosted(env, post, existing, post.permalink ?? '', now);
          log({ lvl: 'warn', stage: 'dispatch.recovered', entity_id: post.id, external_id: existing, err });
          return 'recovered';
        }
      } catch (lookupErr) {
        log({ lvl: 'warn', stage: 'dispatch.lookup', entity_id: post.id, err: String(lookupErr) });
      }
    }

    const attempts = post.attempts + 1;
    if (attempts >= MAX_ATTEMPTS) {
      await env.DB.prepare("UPDATE posts SET status='failed', error = ?, attempts = ? WHERE id = ?").bind(err, attempts, post.id).run();
      await alert(env, `content-engine: post failed (${post.platform})`, `${post.id}\n${err}`, { priority: 'high', fields: { post: post.id, platform: post.platform } });
      log({ lvl: 'error', stage: 'dispatch.failed', entity_id: post.id, err, attempts });
      return 'failed';
    }
    const backoff = BASE_BACKOFF_MS * 2 ** (attempts - 1);
    await env.DB.prepare("UPDATE posts SET status='scheduled', error = ?, attempts = ?, scheduled_at = ? WHERE id = ?")
      .bind(err, attempts, now + backoff, post.id)
      .run();
    log({ lvl: 'warn', stage: 'dispatch.retry', entity_id: post.id, err, attempts, backoff_ms: backoff });
    return 'retry_scheduled';
  }
}

async function markPosted(env: Env, post: PostRow, externalId: string, permalink: string, now: number): Promise<void> {
  await env.DB.prepare("UPDATE posts SET status='posted', external_id = ?, permalink = ?, posted_at = ?, error = NULL WHERE id = ?")
    .bind(externalId, permalink, now, post.id)
    .run();
  await env.DB.prepare('UPDATE experiments SET post_id = ? WHERE draft_id = ?').bind(post.id, post.draft_id).run();
}
