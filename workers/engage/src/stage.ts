import { BRAND } from '../../../shared/brand';
import { alert } from '../../../shared/alert';
import { budgetOk } from '../../../shared/budget';
import { getReplyRateConfig, isAutoEngageOn, isJimmyJamesMode, isReplyFilterOn, isReplyReviewMode } from '../../../shared/kvconfig';
import { generateReply } from '../../../shared/llm';
import { log } from '../../../shared/log';
import { isPaused } from '../../../shared/ops';
import { getAdapter } from '../../../shared/platforms';
import { activeProducts } from '../../../shared/products';
import { detId } from '../../../shared/util';
import { classifyComment } from './classify';
import type { CommentRow, Env, Platform, PostRow, ProductRow, ReplyRow } from '../../../shared/types';

/**
 * engage: automated responses to engagement on OUR OWN posts.
 *
 * Autonomous mode (current defaults): replies go out with no review and no
 * spam filtering. Both are opt-in KV toggles (cfg:reply_mode / cfg:reply_filter).
 *
 * Whether replies send at all is cfg:auto_engage (see isAutoEngageOn). It is
 * independent of the publish path, so "posts by copy-paste, replies by
 * themselves" is a valid configuration.
 *
 * Structural invariants that always hold (correctness, not policy):
 * - Replies only, on our own posts, via official APIs (no API = no action).
 * - Own comments are never replied to — that would self-loop forever.
 * - One reply per comment, ever (UNIQUE comment_id).
 * - Every reply needs a RateGovernorDO slot from `<platform>:<account>:replies`.
 */

const ACCOUNT = BRAND.account;
const LOOKBACK_MS = 7 * 24 * 3_600_000;
const MAX_ATTEMPTS = 3;

export interface EngageResult {
  commentsNew: number;
  repliesDrafted: number;
  posted: number;
  deferred: number;
  failed: number;
}

export async function runEngage(env: Env, now = Date.now()): Promise<EngageResult> {
  if (await isPaused(env)) {
    log({ lvl: 'warn', stage: 'engage.done', err: 'paused', note: 'cfg:paused=on — engage skipped' });
    return { commentsNew: 0, repliesDrafted: 0, posted: 0, deferred: 0, failed: 0 };
  }
  const ingest = await ingestComments(env, now);
  const drafted = await draftReplies(env, now);
  const send = await postDueReplies(env, now);
  const out = { commentsNew: ingest, repliesDrafted: drafted, ...send };
  log({ lvl: 'info', stage: 'engage.done', ...out });
  return out;
}

/** Pull new comments on recent posts; dedupe on external comment id. */
async function ingestComments(env: Env, now: number): Promise<number> {
  const posts = await env.DB.prepare("SELECT * FROM posts WHERE status='posted' AND posted_at >= ?")
    .bind(now - LOOKBACK_MS)
    .all<PostRow>();
  let inserted = 0;
  for (const post of posts.results ?? []) {
    const adapter = getAdapter(env, post.platform);
    let comments;
    try {
      comments = await adapter.fetchComments(env, post);
    } catch (e) {
      log({ lvl: 'error', stage: 'engage.fetch', entity_id: post.id, err: String(e) });
      continue;
    }
    for (const c of comments) {
      const classification = classifyComment(c.text, c.isOwn);
      const id = await detId('c', `${post.platform}:${c.externalCommentId}`);
      const res = await env.DB.prepare(
        `INSERT OR IGNORE INTO comments
           (id, post_id, platform, external_comment_id, author_uid, author_handle, text, classification, created_at, fetched_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)`
      )
        .bind(id, post.id, post.platform, c.externalCommentId, c.authorUid, c.authorHandle, c.text, classification, c.createdAt, now)
        .run();
      if (res.meta.changes > 0) inserted++;
    }
  }
  return inserted;
}

/**
 * Draft replies for reply-worthy comments that don't have one yet.
 * Selecting on "no reply row" (not on insert flags) makes this crash-safe:
 * a worker killed mid-run just re-selects the same comments next cron.
 */
async function draftReplies(env: Env, now: number): Promise<number> {
  const filterOn = await isReplyFilterOn(env);
  // Jimmy James mode: genuine questions get a natural product mention (name
  // only, never a link). The post's own product wins, else the flagship.
  const jimmyMode = await isJimmyJamesMode(env);
  const flagship: ProductRow | null = jimmyMode ? ((await activeProducts(env))[0] ?? null) : null;
  const productCache = new Map<string, ProductRow | null>();
  const pending = await env.DB.prepare(
    `SELECT c.*, d.hook AS post_hook, p.product_id AS post_product_id
     FROM comments c
     JOIN posts p ON p.id = c.post_id
     JOIN drafts d ON d.id = p.draft_id
     WHERE c.classification != 'own'
       AND NOT EXISTS (SELECT 1 FROM replies r WHERE r.comment_id = c.id)
     LIMIT 50`
  ).all<CommentRow & { post_hook: string; post_product_id: string | null }>();

  let drafted = 0;
  for (const c of pending.results ?? []) {
    if (!(await budgetOk(env, 'engage'))) break;
    if (c.classification === 'own') continue;
    if (filterOn && (c.classification === 'spam' || c.classification === 'hostile')) continue;
    let product: ProductRow | null = null;
    if (jimmyMode && c.classification === 'question') {
      if (c.post_product_id) {
        if (!productCache.has(c.post_product_id)) {
          productCache.set(
            c.post_product_id,
            await env.DB.prepare("SELECT * FROM products WHERE id=? AND status='active'").bind(c.post_product_id).first<ProductRow>()
          );
        }
        product = productCache.get(c.post_product_id) ?? null;
      }
      product = product ?? flagship;
    }
    const reply = await generateReply(env, {
      platform: c.platform,
      postHook: c.post_hook,
      commentText: c.text,
      authorHandle: c.author_handle,
      classification: c.classification,
      ...(product ? { product: { name: product.name, tagline: product.tagline } } : {}),
    });
    // Without auto-engage the reply is held for the studio (Jimmy pastes it);
    // with it on, the review gate is the only thing that can still hold it.
    const autoEngage = await isAutoEngageOn(env);
    const status = !autoEngage || (await isReplyReviewMode(env, c.platform)) ? 'pending_review' : 'scheduled';
    const res = await env.DB.prepare(
      `INSERT OR IGNORE INTO replies (id, comment_id, post_id, platform, text, status, attempts, created_at, source, suggested_by)
       VALUES (?,?,?,?,?,?,0,?,?,?)`
    )
      .bind(await detId('r', c.id), c.id, c.post_id, c.platform, reply.text, status, now, 'cloud', reply.model)
      .run();
    if (res.meta.changes > 0) {
      drafted++;
      log({ lvl: 'info', stage: 'engage.draft', entity_id: c.id, classification: c.classification, status });
    }
  }
  return drafted;
}

// ---------- review gate ----------

export async function approveReply(env: Env, replyId: string): Promise<boolean> {
  const res = await env.DB.prepare("UPDATE replies SET status='scheduled' WHERE id = ? AND status='pending_review'").bind(replyId).run();
  return res.meta.changes > 0;
}

export async function rejectReply(env: Env, replyId: string): Promise<boolean> {
  const res = await env.DB.prepare("UPDATE replies SET status='rejected' WHERE id = ? AND status='pending_review'").bind(replyId).run();
  return res.meta.changes > 0;
}

// ---------- sending, governed by the DO ----------

interface SlotResult {
  granted: boolean;
  grantId?: string;
  retryAfterMs?: number;
  reason?: string;
}

async function acquireReplySlot(env: Env, platform: Platform, now: number): Promise<SlotResult> {
  const cfg = await getReplyRateConfig(env, platform);
  const stub = env.RATE_GOVERNOR.get(env.RATE_GOVERNOR.idFromName(`${platform}:${ACCOUNT}:replies`));
  const res = await stub.fetch('https://do/acquire', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ config: cfg, now }),
  });
  return (await res.json()) as SlotResult;
}

async function reportReplySlot(env: Env, platform: Platform, grantId: string, ok: boolean, now: number): Promise<void> {
  const stub = env.RATE_GOVERNOR.get(env.RATE_GOVERNOR.idFromName(`${platform}:${ACCOUNT}:replies`));
  await stub.fetch('https://do/report', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ grantId, ok, now }),
  });
}

async function postDueReplies(env: Env, now: number): Promise<{ posted: number; deferred: number; failed: number }> {
  if (!(await isAutoEngageOn(env))) {
    // Replies stay in pending_review for the studio copy queue — local LLM fills suggestions.
    return { posted: 0, deferred: 0, failed: 0 };
  }
  const due = await env.DB.prepare("SELECT * FROM replies WHERE status='scheduled' ORDER BY created_at LIMIT 20").all<ReplyRow>();
  let posted = 0;
  let deferred = 0;
  let failed = 0;
  const blockedPlatforms = new Set<Platform>();

  for (const reply of due.results ?? []) {
    if (blockedPlatforms.has(reply.platform)) {
      deferred++;
      continue;
    }
    const slot = await acquireReplySlot(env, reply.platform, now);
    if (!slot.granted) {
      // Budget exhausted for this platform: leave rows scheduled; next cron retries.
      blockedPlatforms.add(reply.platform);
      deferred++;
      log({ lvl: 'info', stage: 'engage.defer', entity_id: reply.id, reason: slot.reason, retry_after_ms: slot.retryAfterMs });
      continue;
    }

    // Claim so overlapping crons can't double-reply.
    const claim = await env.DB.prepare("UPDATE replies SET status='posting' WHERE id = ? AND status='scheduled'")
      .bind(reply.id)
      .run();
    if (claim.meta.changes === 0) {
      await reportReplySlot(env, reply.platform, slot.grantId!, false, now);
      continue;
    }

    const comment = await env.DB.prepare('SELECT * FROM comments WHERE id = ?').bind(reply.comment_id).first<CommentRow>();
    const post = await env.DB.prepare('SELECT * FROM posts WHERE id = ?').bind(reply.post_id).first<PostRow>();
    if (!comment || !post) {
      await env.DB.prepare("UPDATE replies SET status='failed', error='comment/post missing' WHERE id = ?").bind(reply.id).run();
      await reportReplySlot(env, reply.platform, slot.grantId!, false, now);
      failed++;
      continue;
    }

    try {
      const adapter = getAdapter(env, reply.platform);
      const result = await adapter.postReply(env, post, comment.external_comment_id, reply.text);
      await env.DB.prepare("UPDATE replies SET status='posted', external_id = ?, posted_at = ?, error = NULL WHERE id = ?")
        .bind(result.externalId, now, reply.id)
        .run();
      await reportReplySlot(env, reply.platform, slot.grantId!, true, now);
      posted++;
      log({ lvl: 'info', stage: 'engage.posted', entity_id: reply.id, external_id: result.externalId });
    } catch (e) {
      const err = String(e);
      await reportReplySlot(env, reply.platform, slot.grantId!, false, now);
      const attempts = reply.attempts + 1;
      if (attempts >= MAX_ATTEMPTS) {
        await env.DB.prepare("UPDATE replies SET status='failed', error = ?, attempts = ? WHERE id = ?").bind(err, attempts, reply.id).run();
        await alert(env, `content-engine: reply failed (${reply.platform})`, `${reply.id}\n${err}`, { fields: { reply: reply.id, platform: reply.platform } });
        failed++;
      } else {
        await env.DB.prepare("UPDATE replies SET status='scheduled', error = ?, attempts = ? WHERE id = ?").bind(err, attempts, reply.id).run();
      }
      log({ lvl: 'error', stage: 'engage.post', entity_id: reply.id, err, attempts });
    }
  }
  return { posted, deferred, failed };
}
