import { describe, expect, it } from 'vitest';
import { runScout } from '../workers/scout/src/stage';
import { forgeSignal } from '../workers/forge/src/stage';
import { renderDraft } from '../workers/render/src/stage';
import { dispatchDue, schedulePost } from '../workers/dispatch/src/stage';
import { runPulse } from '../workers/pulse/src/stage';
import { runEngage } from '../workers/engage/src/stage';
import { runHarvest } from '../workers/harvest/src/stage';
import { detectAnomaly } from '../workers/pulse/src/sentinel';
import { apiFunnel, apiLeaderboard, apiSpend, apiSummary } from '../workers/pulse/src/api';
import { buildDigest, formatDigest, maybeSendDigest } from '../workers/pulse/src/digest';
import { isReviewMode } from '../shared/kvconfig';
import { isPaused } from '../shared/ops';
import { preflight } from '../shared/preflight';
import { enableApiPublish, makeCtx, resetDb, setGenerousRates, type TestCtx } from './helpers';
import type { Env, PostRow } from '../shared/types';

const T0 = Date.UTC(2026, 0, 5, 10, 0, 0);
const T1 = T0 + 48 * 3_600_000;
const T2 = T1 + 73 * 3_600_000;

/** Drive one signal all the way to four POSTED posts (API-publish path). */
async function toPosted(ctx: TestCtx): Promise<void> {
  const { env } = ctx;
  await resetDb(env);
  await setGenerousRates(env);
  await enableApiPublish(env);
  // Clean feature toggles so tests are independent of KV left by earlier tests.
  await env.CONFIG.put('cfg:echo', 'off');
  await env.CONFIG.put('cfg:sentinel', 'off');
  await env.CONFIG.delete('cfg:paused');

  await runScout(env, T0);
  await forgeSignal(env, ctx.qIdeate.msgs[0]!.signalId, T0);
  for (const m of ctx.qRender.drain()) await renderDraft(env, m.draftId);
  for (const m of ctx.qSchedule.drain()) await schedulePost(env, m.draftId, T0);
  await dispatchDue(env, T1);
}

describe('pause kill-switch', () => {
  it('stops every spending + publishing stage when cfg:paused=on', async () => {
    const ctx = makeCtx();
    const { env } = ctx;
    await toPosted(ctx);
    await env.CONFIG.put('cfg:paused', 'on');
    try {
      expect(await isPaused(env)).toBe(true);
      expect(await forgeSignal(env, 's_anything', T0)).toBe('paused');
      expect(await renderDraft(env, 'd_anything')).toBe('paused');
      expect((await dispatchDue(env, T1)).posted).toBe(0);
      const eng = await runEngage(env, T1);
      expect(eng.commentsNew).toBe(0);
      expect(eng.repliesDrafted).toBe(0);
      expect((await runHarvest(env, T1)).engagersSeen).toBe(0);
    } finally {
      await env.CONFIG.delete('cfg:paused');
    }
  });
});

describe('preflight readiness', () => {
  it('is ready in MOCK/copy-paste and flags missing secrets in real API mode', async () => {
    const { env } = makeCtx();
    const mock = await preflight(env, 'dispatch');
    expect(mock.mock).toBe(true);
    expect(mock.ready).toBe(true);

    const realEnv: Env = { ...env, MOCK: undefined, COPY_PASTE_MODE: '0', PLATFORMS: 'facebook' };
    await env.CONFIG.put('cfg:copy_paste', 'off');
    try {
      const real = await preflight(realEnv, 'dispatch');
      expect(real.mock).toBe(false);
      expect(real.copyPaste).toBe(false);
      expect(real.ready).toBe(false);
      expect(real.missing).toContain('FB_PAGE_ID');
      expect(real.missing).toContain('FB_PAGE_ACCESS_TOKEN');
      expect(real.missing).toContain('MEDIA_PUBLIC_BASE');
    } finally {
      await env.CONFIG.delete('cfg:copy_paste');
    }
  });
});

describe('Echo — self-referential follow-up loop', () => {
  it('spawns a follow-up signal + ideate message for a winner, idempotently', async () => {
    const ctx = makeCtx();
    const { env } = ctx;
    await toPosted(ctx);
    await env.CONFIG.put('cfg:echo', 'on');
    await env.CONFIG.put('cfg:echo_threshold', '0'); // any positive score counts as a winner

    const before = ctx.qIdeate.msgs.length;
    await runPulse(env, T2);

    const echoed = (await env.DB.prepare("SELECT COUNT(*) AS c FROM signals WHERE origin LIKE 'echo:%'").first<{ c: number }>())?.c ?? 0;
    expect(echoed).toBeGreaterThanOrEqual(1);
    expect(ctx.qIdeate.msgs.length).toBeGreaterThan(before);

    // Re-running pulse must not create new echoes (24h metrics already recorded).
    await runPulse(env, T2);
    const echoed2 = (await env.DB.prepare("SELECT COUNT(*) AS c FROM signals WHERE origin LIKE 'echo:%'").first<{ c: number }>())?.c ?? 0;
    expect(echoed2).toBe(echoed);

    await env.CONFIG.delete('cfg:echo_threshold');
  });

  it('does nothing when cfg:echo=off', async () => {
    const ctx = makeCtx();
    const { env } = ctx;
    await toPosted(ctx); // sets cfg:echo=off
    await runPulse(env, T2);
    const echoed = (await env.DB.prepare("SELECT COUNT(*) AS c FROM signals WHERE origin LIKE 'echo:%'").first<{ c: number }>())?.c ?? 0;
    expect(echoed).toBe(0);
  });
});

describe('Sentinel — shadowban / anomaly detector', () => {
  it('flags a post far below the platform baseline and can auto-protect', async () => {
    const ctx = makeCtx();
    const { env } = ctx;
    await toPosted(ctx);
    await runPulse(env, T2); // builds 24h baseline across the four posts

    await env.CONFIG.put('cfg:sentinel', 'on');
    await env.CONFIG.put('cfg:sentinel_min', '2');
    await env.CONFIG.put('cfg:sentinel_autoprotect', 'on');

    const post = await env.DB.prepare("SELECT * FROM posts WHERE status='posted' LIMIT 1").first<PostRow>();
    expect(post).not.toBeNull();

    const fired = await detectAnomaly(env, post!, 0.001, T2);
    expect(fired).toBe(true);
    const row = await env.DB.prepare('SELECT kind, ratio FROM anomalies WHERE post_id = ?').bind(post!.id).first<{ kind: string; ratio: number }>();
    expect(row?.kind).toBe('shadowban_suspected');
    expect(row!.ratio).toBeLessThan(0.4);
    // auto-protect raised the review gate for the platform
    expect(await isReviewMode(env, post!.platform)).toBe(true);

    // idempotent: same post + kind won't double-record
    expect(await detectAnomaly(env, post!, 0.001, T2)).toBe(false);

    await env.CONFIG.delete('cfg:sentinel_min');
    await env.CONFIG.delete('cfg:sentinel_autoprotect');
    await env.CONFIG.delete(`cfg:review_mode:${post!.platform}`);
  });

  it('stays quiet without enough baseline samples', async () => {
    const ctx = makeCtx();
    const { env } = ctx;
    await toPosted(ctx);
    await runPulse(env, T2);
    await env.CONFIG.put('cfg:sentinel', 'on');
    await env.CONFIG.put('cfg:sentinel_min', '999'); // never enough
    const post = await env.DB.prepare("SELECT * FROM posts WHERE status='posted' LIMIT 1").first<PostRow>();
    expect(await detectAnomaly(env, post!, 0.001, T2)).toBe(false);
    await env.CONFIG.delete('cfg:sentinel_min');
  });
});

describe('Analytics JSON API', () => {
  it('summary / funnel / leaderboard / spend return coherent numbers', async () => {
    const ctx = makeCtx();
    const { env } = ctx;
    await toPosted(ctx);
    await runPulse(env, T2);

    const summary = (await (await apiSummary(env, T2)).json()) as { posts: { posted: number }; avg24h: number; winners: unknown[] };
    expect(summary.posts.posted).toBe(4);
    expect(summary.avg24h).toBeGreaterThan(0);
    expect(Array.isArray(summary.winners)).toBe(true);

    const funnel = (await (await apiFunnel(env)).json()) as { funnel: Record<string, number> };
    expect(funnel.funnel.posts_posted).toBe(4);
    expect(funnel.funnel.metrics).toBe(16);

    const board = (await (await apiLeaderboard(env)).json()) as { leaderboard: { dimension: string; arms: unknown[] }[] };
    expect(board.leaderboard.length).toBeGreaterThanOrEqual(1);
    expect(board.leaderboard[0]!.arms.length).toBeGreaterThanOrEqual(1);

    const spend = (await (await apiSpend(env, T2)).json()) as { last7: unknown[]; budget: number };
    expect(spend.last7.length).toBe(7);
    expect(spend.budget).toBeGreaterThan(0);
  });
});

describe('Weekly digest', () => {
  it('builds a coherent recap and sends at most once per day', async () => {
    const ctx = makeCtx();
    const { env } = ctx;
    await toPosted(ctx);
    await runPulse(env, T2);

    const d = await buildDigest(env, T2);
    expect(d.postedLast7).toBe(4);
    expect(d.topPost).not.toBeNull();
    const fmt = formatDigest(d);
    expect(fmt.title).toContain('weekly digest');
    expect(fmt.message).toContain('Weekly recap');

    await env.CONFIG.put('cfg:digest_force', 'on');
    try {
      expect(await maybeSendDigest(env, T2)).toBe(true);
      expect(await maybeSendDigest(env, T2)).toBe(false); // day-guard blocks the repeat
    } finally {
      await env.CONFIG.delete('cfg:digest_force');
      await env.CONFIG.delete(`digest_sent:${new Date(T2).toISOString().slice(0, 10)}`);
    }
  });
});
