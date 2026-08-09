import { engagementScore } from '../../../shared/engagement';
import { getWeights } from '../../../shared/kvconfig';
import { log } from '../../../shared/log';
import { detId } from '../../../shared/util';
import { classifyComment } from '../../engage/src/classify';
import { maybeEcho } from '../../pulse/src/echo';
import { detectAnomaly } from '../../pulse/src/sentinel';
import type { Env, PostRow } from '../../../shared/types';

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status });
}

export async function markPosted(env: Env, body: { postId?: string; permalink?: string }): Promise<Response> {
  if (!body.postId) return json({ err: 'postId required' }, 400);
  const now = Date.now();
  const res = await env.DB.prepare(
    `UPDATE posts SET status='posted', posted_at=?, permalink=?, external_id=COALESCE(external_id, ?), error=NULL
     WHERE id=? AND status IN ('pending_review','scheduled')`
  )
    .bind(now, body.permalink ?? null, body.permalink ?? `manual_${body.postId}`, body.postId)
    .run();
  if (res.meta.changes > 0) {
    await env.DB.prepare('UPDATE experiments SET post_id=? WHERE draft_id=(SELECT draft_id FROM posts WHERE id=?)')
      .bind(body.postId, body.postId)
      .run();
  }
  return json({ ok: true, changes: res.meta.changes });
}

export async function rejectPost(env: Env, body: { postId?: string }): Promise<Response> {
  if (!body.postId) return json({ err: 'postId required' }, 400);
  const res = await env.DB.prepare("UPDATE posts SET status='rejected' WHERE id=? AND status='pending_review'").bind(body.postId).run();
  return json({ ok: true, changes: res.meta.changes });
}

export async function markReplied(env: Env, body: { replyId?: string }): Promise<Response> {
  if (!body.replyId) return json({ err: 'replyId required' }, 400);
  const res = await env.DB.prepare(
    "UPDATE replies SET status='posted', posted_at=?, external_id=COALESCE(external_id, ?) WHERE id=? AND status IN ('pending_review','scheduled')"
  )
    .bind(Date.now(), `manual_${body.replyId}`, body.replyId)
    .run();
  return json({ ok: true, changes: res.meta.changes });
}

export async function rejectReply(env: Env, body: { replyId?: string }): Promise<Response> {
  if (!body.replyId) return json({ err: 'replyId required' }, 400);
  const res = await env.DB.prepare("UPDATE replies SET status='rejected' WHERE id=? AND status='pending_review'").bind(body.replyId).run();
  return json({ ok: true, changes: res.meta.changes });
}

export async function createCampaign(env: Env, body: Record<string, string>): Promise<Response> {
  if (!body.name?.trim()) return json({ err: 'name required' }, 400);
  const now = Date.now();
  const id = await detId('camp', `${body.name}:${now}`);
  await env.DB.prepare("UPDATE campaigns SET status='paused' WHERE status='active'").run();
  await env.DB.prepare(
    `INSERT INTO campaigns (id, name, goal, brief, tone, cta_pref, platforms, post_hours, status, created_at, updated_at)
     VALUES (?,?,?,?,?,?,'["facebook"]','[7,12,18,21]','active',?,?)`
  )
    .bind(id, body.name.trim(), body.goal ?? '', body.brief ?? '', body.tone ?? 'direct', body.cta_pref ?? 'comment_prompt', now, now)
    .run();
  return json({ ok: true, id });
}

export async function updateCampaign(env: Env, body: Record<string, string>): Promise<Response> {
  if (!body.id) return json({ err: 'id required' }, 400);
  const now = Date.now();
  if (body.status === 'active') {
    await env.DB.prepare("UPDATE campaigns SET status='paused' WHERE status='active' AND id != ?").bind(body.id).run();
  }
  await env.DB.prepare(
    `UPDATE campaigns SET name=?, goal=?, brief=?, tone=?, cta_pref=?, status=?, updated_at=? WHERE id=?`
  )
    .bind(body.name ?? '', body.goal ?? '', body.brief ?? '', body.tone ?? 'direct', body.cta_pref ?? 'comment_prompt', body.status ?? 'active', now, body.id)
    .run();
  return json({ ok: true });
}

// ---- product catalogue (Jimmy James mode marketing) ----

function productPriority(raw: string | undefined): number {
  const n = Number(raw ?? 1);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1;
}

export async function createProduct(env: Env, body: Record<string, string>): Promise<Response> {
  if (!body.name?.trim()) return json({ err: 'name required' }, 400);
  const now = Date.now();
  const id = await detId('prod', `${body.name}:${now}`);
  await env.DB.prepare(
    `INSERT INTO products (id, name, tagline, description, url, price, priority, status, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,'active',?,?)`
  )
    .bind(id, body.name.trim(), body.tagline ?? '', body.description ?? '', body.url ?? '', body.price ?? '', productPriority(body.priority), now, now)
    .run();
  return json({ ok: true, id });
}

export async function updateProduct(env: Env, body: Record<string, string>): Promise<Response> {
  if (!body.id) return json({ err: 'id required' }, 400);
  const status = body.status === 'archived' ? 'archived' : 'active';
  await env.DB.prepare(
    `UPDATE products SET name=?, tagline=?, description=?, url=?, price=?, priority=?, status=?, updated_at=? WHERE id=?`
  )
    .bind(body.name ?? '', body.tagline ?? '', body.description ?? '', body.url ?? '', body.price ?? '', productPriority(body.priority), status, Date.now(), body.id)
    .run();
  return json({ ok: true });
}

/**
 * One-tap mode switches (write the KV knobs, no redeploy).
 * `jimmyJames` runs the whole engine as Jimmy; `autoEngage` only lets replies
 * send by themselves, so it can be flipped on its own while posts stay
 * copy-paste. At least one must be supplied.
 */
export async function setMode(env: Env, body: { jimmyJames?: string; autoEngage?: string }): Promise<Response> {
  const knobs: { key: string; field: 'jimmyJames' | 'autoEngage' }[] = [
    { key: 'cfg:jimmy_james', field: 'jimmyJames' },
    { key: 'cfg:auto_engage', field: 'autoEngage' },
  ];
  const applied: Record<string, string> = {};
  for (const { key, field } of knobs) {
    const val = body[field];
    if (val === undefined) continue;
    if (val !== 'on' && val !== 'off') return json({ err: `${field} must be 'on' or 'off'` }, 400);
    await env.CONFIG.put(key, val);
    log({ lvl: 'info', stage: 'studio.mode', note: `${key}=${val}` });
    applied[field] = val;
  }
  if (Object.keys(applied).length === 0) return json({ err: 'jimmyJames or autoEngage required' }, 400);
  return json({ ok: true, ...applied });
}

export async function ingestComment(env: Env, body: { postId?: string; authorHandle?: string; text?: string }): Promise<Response> {
  if (!body.postId || !body.text?.trim() || !body.authorHandle) return json({ err: 'postId, authorHandle, text required' }, 400);
  const post = await env.DB.prepare('SELECT * FROM posts WHERE id=?').bind(body.postId).first<{ id: string; platform: string }>();
  if (!post) return json({ err: 'post not found' }, 404);
  const now = Date.now();
  const externalId = `manual_${await detId('mc', `${body.postId}:${body.authorHandle}:${body.text}`)}`;
  const classification = classifyComment(body.text, false);
  const commentId = await detId('c', `${post.platform}:${externalId}`);
  await env.DB.prepare(
    `INSERT OR IGNORE INTO comments (id, post_id, platform, external_comment_id, author_uid, author_handle, text, classification, created_at, fetched_at)
     VALUES (?,?,?,?,?,?,?,?,?,?)`
  )
    .bind(commentId, post.id, post.platform, externalId, body.authorHandle, body.authorHandle, body.text.trim(), classification, now, now)
    .run();
  return json({ ok: true, commentId, classification });
}

export async function saveMetrics(env: Env, body: Record<string, unknown>): Promise<Response> {
  const postId = String(body.postId ?? '');
  if (!postId) return json({ err: 'postId required' }, 400);
  const tOffset = Number(body.tOffset ?? 24);
  const snap = {
    impressions: Number(body.impressions ?? 0),
    views: Number(body.views ?? body.impressions ?? 0),
    likes: Number(body.likes ?? 0),
    comments: Number(body.comments ?? 0),
    shares: Number(body.shares ?? 0),
    saves: Number(body.saves ?? 0),
    ctr: 0,
    watch_pct: 0,
  };
  const score = engagementScore(snap, await getWeights(env));
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO metrics (id, post_id, t_offset, impressions, views, likes, comments, shares, saves, ctr, watch_pct, engagement_score, captured_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(post_id, t_offset) DO UPDATE SET
       impressions=excluded.impressions, views=excluded.views, likes=excluded.likes, comments=excluded.comments,
       shares=excluded.shares, saves=excluded.saves, engagement_score=excluded.engagement_score, captured_at=excluded.captured_at`
  )
    .bind(await detId('m', `${postId}:${tOffset}`), postId, tOffset, snap.impressions, snap.views, snap.likes, snap.comments, snap.shares, snap.saves, snap.ctr, snap.watch_pct, score, now)
    .run();
  if (tOffset === 24) {
    await env.DB.prepare("UPDATE experiments SET value=?, outcome_metric='engagement_24h' WHERE post_id=?").bind(score, postId).run();
    // Winning posts feed the Echo flywheel; suppressed posts trip the Sentinel.
    const post = await env.DB.prepare('SELECT * FROM posts WHERE id=?').bind(postId).first<PostRow>();
    if (post) {
      try {
        await detectAnomaly(env, post, score, now);
      } catch (e) {
        log({ lvl: 'warn', stage: 'studio.sentinel', entity_id: postId, err: String(e) });
      }
      try {
        await maybeEcho(env, post, score, now);
      } catch (e) {
        log({ lvl: 'warn', stage: 'studio.echo', entity_id: postId, err: String(e) });
      }
    }
  }
  return json({ ok: true, engagement_score: score });
}

/** Local LLM pulls unanswered comments + brand context. */
export async function syncPull(env: Env): Promise<Response> {
  const comments = await env.DB.prepare(
    `SELECT c.id AS comment_id, c.text, c.author_handle, c.classification, c.platform, d.hook AS post_hook, camp.brief AS campaign_brief
     FROM comments c
     JOIN posts p ON p.id = c.post_id
     JOIN drafts d ON d.id = p.draft_id
     LEFT JOIN campaigns camp ON camp.id = COALESCE(p.campaign_id, d.campaign_id)
     WHERE c.classification != 'own'
       AND NOT EXISTS (SELECT 1 FROM replies r WHERE r.comment_id = c.id AND r.status != 'rejected')
     ORDER BY c.fetched_at DESC LIMIT 40`
  ).all();
  const voice = await env.DB.prepare(
    `SELECT d.hook, d.body, d.cta, r.text AS reply_text
     FROM drafts d
     LEFT JOIN posts p ON p.draft_id = d.id
     LEFT JOIN replies r ON r.post_id = p.id AND r.status='posted'
     ORDER BY d.created_at DESC LIMIT 30`
  ).all();
  const campaign = await env.DB.prepare("SELECT * FROM campaigns WHERE status='active' LIMIT 1").first();
  return json({ comments: comments.results ?? [], voice_samples: voice.results ?? [], campaign });
}

/** Local LLM pushes suggested replies. */
export async function syncPush(env: Env, body: { suggestions?: { commentId: string; text: string; model?: string }[] }): Promise<Response> {
  const suggestions = body.suggestions ?? [];
  let written = 0;
  const now = Date.now();
  for (const s of suggestions) {
    if (!s.commentId || !s.text?.trim()) continue;
    const comment = await env.DB.prepare('SELECT post_id, platform FROM comments WHERE id=?').bind(s.commentId).first<{ post_id: string; platform: string }>();
    if (!comment) continue;
    const id = await detId('r', s.commentId);
    const res = await env.DB.prepare(
      `INSERT INTO replies (id, comment_id, post_id, platform, text, status, attempts, created_at, source, suggested_by)
       VALUES (?,?,?,?,?,'pending_review',0,?,?,?)
       ON CONFLICT(comment_id) DO UPDATE SET
         text=excluded.text, status='pending_review', source='local', suggested_by=excluded.suggested_by
       WHERE replies.status IN ('pending_review','scheduled')`
    )
      .bind(id, s.commentId, comment.post_id, comment.platform, s.text.trim().slice(0, 250), now, 'local', s.model ?? 'local-ollama')
      .run();
    if (res.meta.changes > 0) written++;
  }
  return json({ ok: true, written });
}
