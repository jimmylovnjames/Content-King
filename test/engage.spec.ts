import { describe, expect, it } from 'vitest';
import { runScout } from '../workers/scout/src/stage';
import { forgeSignal, N_VARIANTS } from '../workers/forge/src/stage';
import { renderDraft } from '../workers/render/src/stage';
import { approvePost, dispatchDue, schedulePost } from '../workers/dispatch/src/stage';
import { approveReply, runEngage } from '../workers/engage/src/stage';
import { count, makeCtx, resetDb, setGenerousRates, type TestCtx } from './helpers';
import type { Env } from '../shared/types';

const T0 = Date.UTC(2026, 2, 2, 10, 0, 0);
const T1 = T0 + 48 * 3_600_000; // dispatch
const T2 = T1 + 2 * 3_600_000; //  engage

/** Drive one signal to 4 posted posts. */
async function postFourPosts(ctx: TestCtx, env: Env): Promise<void> {
  await runScout(env, T0);
  await forgeSignal(env, ctx.qIdeate.msgs[0]!.signalId, T0);
  for (const m of ctx.qRender.drain()) await renderDraft(env, m.draftId);
  for (const m of ctx.qSchedule.drain()) await schedulePost(env, m.draftId, T0);
  const pending = await env.DB.prepare("SELECT id FROM posts WHERE status='pending_review'").all<{ id: string }>();
  for (const p of pending.results ?? []) await approvePost(env, p.id);
  await dispatchDue(env, T1);
}

async function setReplyRates(env: Env, perHour: number, perDay: number): Promise<void> {
  const cfg = JSON.stringify({ perHour, perDay, minSpacingMs: 0, jitterMs: 0 });
  await env.CONFIG.put('cfg:reply_rate:facebook', cfg);
  await env.CONFIG.put('cfg:reply_rate:tiktok', cfg);
}

describe('engage: automated responses to engagement', () => {
  it('ingests comments, skips spam + own comments, gates replies for review, then posts them via the governor', async () => {
    const ctx = makeCtx();
    const { env } = ctx;
    await resetDb(env);
    await setGenerousRates(env);
    await setReplyRates(env, 100, 100);

    await postFourPosts(ctx, env);
    expect(await count(env, 'posts')).toBe(N_VARIANTS);

    // pass 1: ingest + draft; replies held for human review, nothing sent
    const first = await runEngage(env, T2);
    expect(first.commentsNew).toBe(N_VARIANTS * 4); // 4 mock comments per post
    expect(first.repliesDrafted).toBe(N_VARIANTS * 2); // spam + own comment are skipped
    expect(first.posted).toBe(0);
    const skipped = await env.DB.prepare("SELECT COUNT(*) AS c FROM comments WHERE classification='skip'").first<{ c: number }>();
    expect(skipped?.c).toBe(N_VARIANTS * 2);
    expect(await count(env, 'replies')).toBe(N_VARIANTS * 2);
    const held = await env.DB.prepare("SELECT COUNT(*) AS c FROM replies WHERE status='pending_review'").first<{ c: number }>();
    expect(held?.c).toBe(N_VARIANTS * 2); // review gate default ON

    // approve everything, pass 2 sends
    const pendingReplies = await env.DB.prepare("SELECT id FROM replies WHERE status='pending_review'").all<{ id: string }>();
    for (const r of pendingReplies.results ?? []) expect(await approveReply(env, r.id)).toBe(true);
    const second = await runEngage(env, T2 + 60_000);
    expect(second.posted).toBe(N_VARIANTS * 2);
    const posted = await env.DB.prepare(
      "SELECT COUNT(*) AS c FROM replies WHERE status='posted' AND external_id IS NOT NULL"
    ).first<{ c: number }>();
    expect(posted?.c).toBe(N_VARIANTS * 2);
  });

  it('is idempotent: replaying engage creates zero duplicate comments or replies', async () => {
    const ctx = makeCtx();
    const { env } = ctx;
    await resetDb(env);
    await setGenerousRates(env);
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
    await setReplyRates(env, 2, 10);
    await env.CONFIG.put('cfg:reply_mode:facebook', 'off'); // no review gate for this test
    await env.CONFIG.put('cfg:reply_mode:tiktok', 'off');

    await postFourPosts(ctx, env);
    // fresh hour bucket, but still inside the 7-day comment lookback
    const t = T2 + 5 * 3_600_000;
    const result = await runEngage(env, t);
    expect(result.repliesDrafted).toBe(8);
    expect(result.posted).toBe(2); // per-hour budget
    expect(result.deferred).toBe(6); // left scheduled for the next cron
    const scheduled = await env.DB.prepare("SELECT COUNT(*) AS c FROM replies WHERE status='scheduled'").first<{ c: number }>();
    expect(scheduled?.c).toBe(6);
  });
});
