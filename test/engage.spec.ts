import { describe, expect, it } from 'vitest';
import { runScout } from '../workers/scout/src/stage';
import { forgeSignal, N_VARIANTS } from '../workers/forge/src/stage';
import { renderDraft } from '../workers/render/src/stage';
import { dispatchDue, schedulePost } from '../workers/dispatch/src/stage';
import { approveReply, runEngage } from '../workers/engage/src/stage';
import { isAutoEngageOn, isCopyPasteMode, isJimmyJamesMode } from '../shared/kvconfig';
import { preflight } from '../shared/preflight';
import {
  clearAutoEngage,
  clearJimmyMode,
  count,
  enableApiPublish,
  enableAutoEngage,
  enableCopyPaste,
  enableJimmyMode,
  makeCtx,
  resetDb,
  setGenerousRates,
  type TestCtx,
} from './helpers';
import type { Env } from '../shared/types';

const T0 = Date.UTC(2026, 2, 2, 10, 0, 0);
const T1 = T0 + 48 * 3_600_000; // dispatch
const T2 = T1 + 2 * 3_600_000; //  engage

// mock: 4 comments per post (question, praise, spam, our own comment)
const COMMENTS_PER_POST = 4;
const REPLYABLE_PER_POST = 3; // everything except our own comment (loop guard)

/** Drive one signal to 4 posted posts (autonomous mode: no approvals needed). */
async function postFourPosts(ctx: TestCtx, env: Env): Promise<void> {
  await runScout(env, T0);
  await forgeSignal(env, ctx.qIdeate.msgs[0]!.signalId, T0);
  for (const m of ctx.qRender.drain()) await renderDraft(env, m.draftId);
  for (const m of ctx.qSchedule.drain()) await schedulePost(env, m.draftId, T0);
  await dispatchDue(env, T1);
}

async function setReplyRates(env: Env, perHour: number, perDay: number): Promise<void> {
  const cfg = JSON.stringify({ perHour, perDay, minSpacingMs: 0, jitterMs: 0 });
  await env.CONFIG.put('cfg:reply_rate:facebook', cfg);
  await env.CONFIG.put('cfg:reply_rate:tiktok', cfg);
}

describe('engage: automated responses to engagement', () => {
  it('API mode: ingests comments, replies to everything except our own, sends in the same run', async () => {
    const ctx = makeCtx();
    const { env } = ctx;
    await resetDb(env);
    await setGenerousRates(env);
    await enableApiPublish(env);
    await setReplyRates(env, 100, 100);

    await postFourPosts(ctx, env);
    expect(await count(env, 'posts')).toBe(N_VARIANTS);

    const result = await runEngage(env, T2);
    expect(result.commentsNew).toBe(N_VARIANTS * COMMENTS_PER_POST);
    expect(result.repliesDrafted).toBe(N_VARIANTS * REPLYABLE_PER_POST); // spam+hostile included, own excluded
    expect(result.posted).toBe(N_VARIANTS * REPLYABLE_PER_POST);

    const own = await env.DB.prepare("SELECT COUNT(*) AS c FROM comments WHERE classification='own'").first<{ c: number }>();
    expect(own?.c).toBe(N_VARIANTS);
    const posted = await env.DB.prepare(
      "SELECT COUNT(*) AS c FROM replies WHERE status='posted' AND external_id IS NOT NULL"
    ).first<{ c: number }>();
    expect(posted?.c).toBe(N_VARIANTS * REPLYABLE_PER_POST);
  });

  it('copy-paste mode: drafts replies for the studio inbox but never API-sends them', async () => {
    const ctx = makeCtx();
    const { env } = ctx;
    await resetDb(env);
    await setGenerousRates(env);
    await enableApiPublish(env); // need posts to exist as posted first
    await setReplyRates(env, 100, 100);
    await postFourPosts(ctx, env);
    await enableCopyPaste(env);

    const result = await runEngage(env, T2);
    expect(result.repliesDrafted).toBe(N_VARIANTS * REPLYABLE_PER_POST);
    expect(result.posted).toBe(0);
    const pending = await env.DB.prepare("SELECT COUNT(*) AS c FROM replies WHERE status='pending_review'").first<{ c: number }>();
    expect(pending?.c).toBe(N_VARIANTS * REPLYABLE_PER_POST);
  });

  it('review gate and spam filter still work as opt-ins', async () => {
    const ctx = makeCtx();
    const { env } = ctx;
    await resetDb(env);
    await setGenerousRates(env);
    await enableApiPublish(env);
    await setReplyRates(env, 100, 100);
    await env.CONFIG.put('cfg:reply_mode:facebook', 'on');
    await env.CONFIG.put('cfg:reply_mode:tiktok', 'on');
    await env.CONFIG.put('cfg:reply_filter', 'on');
    try {
      await postFourPosts(ctx, env);
      const first = await runEngage(env, T2);
      expect(first.repliesDrafted).toBe(N_VARIANTS * 2); // filter on: spam skipped, question+praise kept
      expect(first.posted).toBe(0); // gate on: held for review
      const pendingReplies = await env.DB.prepare("SELECT id FROM replies WHERE status='pending_review'").all<{ id: string }>();
      expect(pendingReplies.results?.length).toBe(N_VARIANTS * 2);
      for (const r of pendingReplies.results ?? []) expect(await approveReply(env, r.id)).toBe(true);
      const second = await runEngage(env, T2 + 60_000);
      expect(second.posted).toBe(N_VARIANTS * 2);
    } finally {
      await env.CONFIG.delete('cfg:reply_mode:facebook');
      await env.CONFIG.delete('cfg:reply_mode:tiktok');
      await env.CONFIG.delete('cfg:reply_filter');
    }
  });

  it('is idempotent: replaying engage creates zero duplicate comments or replies', async () => {
    const ctx = makeCtx();
    const { env } = ctx;
    await resetDb(env);
    await setGenerousRates(env);
    await enableApiPublish(env);
    await setReplyRates(env, 100, 100);
    await postFourPosts(ctx, env);

    await runEngage(env, T2);
    const comments = await count(env, 'comments');
    const replies = await count(env, 'replies');
    const replay = await runEngage(env, T2);
    expect(replay.commentsNew).toBe(0);
    expect(replay.repliesDrafted).toBe(0);
    expect(await count(env, 'comments')).toBe(comments);
    expect(await count(env, 'replies')).toBe(replies);
  });

  it('cannot reply past the governor budget: 2/hr sends exactly two, defers the rest', async () => {
    const ctx = makeCtx();
    const { env } = ctx;
    await resetDb(env);
    await setGenerousRates(env);
    await enableApiPublish(env);
    await setReplyRates(env, 2, 1000); // high day cap: only the hourly budget binds here

    await postFourPosts(ctx, env);
    // fresh hour bucket, but still inside the 7-day comment lookback
    const t = T2 + 5 * 3_600_000;
    const result = await runEngage(env, t);
    expect(result.repliesDrafted).toBe(N_VARIANTS * REPLYABLE_PER_POST);
    expect(result.posted).toBe(2); // per-hour budget
    expect(result.deferred).toBe(N_VARIANTS * REPLYABLE_PER_POST - 2); // left scheduled for the next cron
    const scheduled = await env.DB.prepare("SELECT COUNT(*) AS c FROM replies WHERE status='scheduled'").first<{ c: number }>();
    expect(scheduled?.c).toBe(N_VARIANTS * REPLYABLE_PER_POST - 2);
  });
});

describe('autonomous engagement replies (cfg:auto_engage)', () => {
  // The RateGovernorDO is shared across this file and remembers `lastGrantAt`,
  // so a run at an earlier timestamp than a previous test's would be denied for
  // spacing. Sit after the latest grant any test above makes (T2 + 5h).
  const T3 = T2 + 10 * 3_600_000;

  /** Post four posts via the API path, then hand the engine back to copy-paste. */
  async function postThenCopyPaste(ctx: TestCtx, env: Env): Promise<void> {
    await resetDb(env);
    await setGenerousRates(env);
    await enableApiPublish(env);
    await setReplyRates(env, 100, 100);
    await postFourPosts(ctx, env);
    await enableCopyPaste(env);
  }

  it('sends replies while posts stay copy-paste — the two paths are independent', async () => {
    const ctx = makeCtx();
    const { env } = ctx;
    await postThenCopyPaste(ctx, env);
    await enableAutoEngage(env);
    try {
      const result = await runEngage(env, T3);
      expect(result.repliesDrafted).toBe(N_VARIANTS * REPLYABLE_PER_POST);
      // The whole point: replies go out even though copy-paste is still on.
      expect(result.posted).toBe(N_VARIANTS * REPLYABLE_PER_POST);
      const held = await env.DB.prepare("SELECT COUNT(*) AS c FROM replies WHERE status='pending_review'").first<{ c: number }>();
      expect(held?.c).toBe(0);
      // Posts themselves must NOT have been touched by the reply switch.
      expect(await isCopyPasteMode(env)).toBe(true);
    } finally {
      await clearAutoEngage(env);
    }
  });

  it('off is a kill switch for replies alone, even in Jimmy James mode', async () => {
    const ctx = makeCtx();
    const { env } = ctx;
    await resetDb(env);
    await setGenerousRates(env);
    await enableApiPublish(env);
    await setReplyRates(env, 100, 100);
    await postFourPosts(ctx, env);
    await enableJimmyMode(env);
    await env.CONFIG.put('cfg:auto_engage', 'off');
    try {
      // Jimmy James mode normally implies auto-replies; the explicit knob wins.
      expect(await isJimmyJamesMode(env)).toBe(true);
      expect(await isAutoEngageOn(env)).toBe(false);
      const result = await runEngage(env, T3);
      expect(result.repliesDrafted).toBe(N_VARIANTS * REPLYABLE_PER_POST);
      expect(result.posted).toBe(0);
    } finally {
      await clearAutoEngage(env);
      await clearJimmyMode(env);
    }
  });

  it('does not bypass the review gate', async () => {
    const ctx = makeCtx();
    const { env } = ctx;
    await postThenCopyPaste(ctx, env);
    await enableAutoEngage(env);
    await env.CONFIG.put('cfg:reply_mode:facebook', 'on');
    try {
      const first = await runEngage(env, T3);
      expect(first.posted).toBe(0); // gate still holds them
      const pending = await env.DB.prepare("SELECT id FROM replies WHERE status='pending_review'").all<{ id: string }>();
      expect(pending.results?.length).toBe(N_VARIANTS * REPLYABLE_PER_POST);
      for (const r of pending.results ?? []) expect(await approveReply(env, r.id)).toBe(true);
      // Approved replies still send under copy-paste, because auto-engage is on.
      const second = await runEngage(env, T3 + 60_000);
      expect(second.posted).toBe(N_VARIANTS * REPLYABLE_PER_POST);
    } finally {
      await env.CONFIG.delete('cfg:reply_mode:facebook');
      await clearAutoEngage(env);
    }
  });

  it('resolves precedence: KV beats the var, which beats Jimmy James, which beats the publish path', async () => {
    const { env } = makeCtx();
    await enableCopyPaste(env);
    try {
      // 4. fallback — copy-paste holds replies, API-publish sends them
      expect(await isAutoEngageOn(env)).toBe(false);
      await enableApiPublish(env);
      expect(await isAutoEngageOn(env)).toBe(true);
      await enableCopyPaste(env);

      // 3. Jimmy James mode implies autonomous replies
      await enableJimmyMode(env);
      expect(await isAutoEngageOn(env)).toBe(true);
      await clearJimmyMode(env);

      // 2. the deploy-time var
      expect(await isAutoEngageOn({ ...env, AUTO_ENGAGE: '1' })).toBe(true);
      expect(await isAutoEngageOn({ ...env, AUTO_ENGAGE: '0' })).toBe(false);

      // 1. explicit KV wins over both
      await env.CONFIG.put('cfg:auto_engage', 'off');
      await enableJimmyMode(env);
      expect(await isAutoEngageOn({ ...env, AUTO_ENGAGE: '1' })).toBe(false);
      await env.CONFIG.put('cfg:auto_engage', 'on');
      expect(await isAutoEngageOn({ ...env, AUTO_ENGAGE: '0' })).toBe(true);
    } finally {
      await clearAutoEngage(env);
      await clearJimmyMode(env);
      await enableCopyPaste(env);
    }
  });

  it('preflight demands Facebook credentials once replies send under copy-paste', async () => {
    const { env } = makeCtx();
    const live: Env = { ...env, MOCK: '0', PLATFORMS: 'facebook' };
    await enableCopyPaste(env);
    try {
      // Copy-paste alone: engage publishes nothing, so no FB secrets needed.
      const idle = await preflight(live, 'engage');
      expect(idle.autoEngage).toBe(false);
      expect(idle.missing).not.toContain('FB_PAGE_ACCESS_TOKEN');

      await enableAutoEngage(env);
      const sending = await preflight(live, 'engage');
      expect(sending.autoEngage).toBe(true);
      expect(sending.copyPaste).toBe(true);
      expect(sending.missing).toContain('FB_PAGE_ID');
      expect(sending.missing).toContain('FB_PAGE_ACCESS_TOKEN');
      expect(sending.ready).toBe(false);
    } finally {
      await clearAutoEngage(env);
    }
  });
});
