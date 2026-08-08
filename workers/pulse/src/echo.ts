import { log } from '../../../shared/log';
import { detId, sha256Hex, utcDay } from '../../../shared/util';
import type { DraftRow, Env, PostRow, SignalRow } from '../../../shared/types';

/**
 * Echo — the self-referential content flywheel.
 *
 * When a post's 24h engagement is a strong outlier (a genuine winner), the
 * engine feeds on its own success: it spawns a synthetic *follow-up* signal
 * ("the follow-up") derived from the winning post and enqueues it straight into
 * the ideate queue, so forge produces a fresh variant group on the same angle
 * while it's still hot. Organic signals still flow from scout — this just lets
 * proven winners jump the queue.
 *
 * Safety rails:
 *  - only fires above `cfg:echo_threshold` (default 0.8 — real winners only);
 *  - a per-day cap (`cfg:echo_cap`, default 5) bounds the flywheel;
 *  - deterministic id from the parent post => INSERT OR IGNORE makes it
 *    idempotent, so a post can echo at most once ever;
 *  - `cfg:echo=off` disables it entirely.
 */

const DEFAULT_THRESHOLD = 0.8;
const DEFAULT_DAILY_CAP = 5;

async function enabled(env: Env): Promise<boolean> {
  return (await env.CONFIG.get('cfg:echo')) !== 'off';
}

async function threshold(env: Env): Promise<number> {
  const raw = await env.CONFIG.get('cfg:echo_threshold');
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) ? n : DEFAULT_THRESHOLD;
}

async function dailyCap(env: Env): Promise<number> {
  const raw = await env.CONFIG.get('cfg:echo_cap');
  const n = raw ? Number(raw) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_DAILY_CAP;
}

export async function maybeEcho(env: Env, post: PostRow, score: number, now = Date.now()): Promise<boolean> {
  if (!(await enabled(env))) return false;
  if (score < (await threshold(env))) return false;

  const capKey = `echo:${utcDay(now)}`;
  const used = Number((await env.CONFIG.get(capKey)) ?? '0');
  const cap = await dailyCap(env);
  if (used >= cap) {
    log({ lvl: 'info', stage: 'pulse.echo', entity_id: post.id, err: 'daily_cap', used, cap });
    return false;
  }

  const draft = await env.DB.prepare('SELECT * FROM drafts WHERE id = ?').bind(post.draft_id).first<DraftRow>();
  if (!draft) return false;
  const signal = await env.DB.prepare('SELECT * FROM signals WHERE id = ?').bind(draft.signal_id).first<SignalRow>();
  if (!signal) return false;

  const origin = `echo:${post.id}`;
  const id = await detId('s', origin);
  const hash = await sha256Hex(origin);
  const title = `${signal.title} — the follow-up`;
  const raw = JSON.stringify({ echo_of_post: post.id, parent_signal: signal.id, winning_hook: draft.hook, score });

  const res = await env.DB.prepare(
    `INSERT OR IGNORE INTO signals (id, source, url, title, raw, topic, velocity, first_seen, hash, origin)
     VALUES (?,?,?,?,?,?,?,?,?,?)`
  )
    .bind(id, 'echo', signal.url, title, raw, signal.topic, Math.max(signal.velocity, score * 100), now, hash, origin)
    .run();

  if (res.meta.changes === 0) return false; // already echoed this post

  await env.CONFIG.put(capKey, String(used + 1), { expirationTtl: 86400 * 2 });
  await env.Q_IDEATE.send({ signalId: id });
  log({ lvl: 'info', stage: 'pulse.echo', entity_id: id, parent_post: post.id, score });
  return true;
}
