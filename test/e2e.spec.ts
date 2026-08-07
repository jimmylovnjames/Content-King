import { describe, expect, it } from 'vitest';
import { runScout } from '../workers/scout/src/stage';
import { forgeSignal, N_VARIANTS } from '../workers/forge/src/stage';
import { renderDraft } from '../workers/render/src/stage';
import { dispatchDue, schedulePost } from '../workers/dispatch/src/stage';
import { runPulse } from '../workers/pulse/src/stage';
import { runHarvest } from '../workers/harvest/src/stage';
import { allCounts, count, enableApiPublish, enableCopyPaste, makeCtx, resetDb, setGenerousRates, setTightRates } from './helpers';
import { markPosted } from '../workers/studio/src/api';

const T0 = Date.UTC(2026, 0, 5, 10, 0, 0); // scout/forge/render time
const T1 = T0 + 48 * 3_600_000; //            dispatch time (everything due)
const T2 = T1 + 73 * 3_600_000; //            pulse time (all four offsets due)

describe('MOCK=1 end-to-end loop', () => {
  it('produces signals -> 4 drafts -> 4 assets -> 4 posts -> metrics at all offsets -> learnings -> scored lead', async () => {
    const ctx = makeCtx();
    const { env } = ctx;
    await resetDb(env);
    await setGenerousRates(env);
    await enableApiPublish(env);

    // [1] scout
    const scout = await runScout(env, T0);
    expect(scout.accepted).toBeGreaterThanOrEqual(1);
    expect(await count(env, 'signals')).toBeGreaterThanOrEqual(1);
    expect(ctx.qIdeate.msgs.length).toBe(scout.accepted);

    // [2] forge — drive ONE signal through the rest of the loop
    const first = ctx.qIdeate.msgs[0]!;
    expect(await forgeSignal(env, first.signalId, T0)).toBe('done');
    expect(await count(env, 'drafts')).toBe(N_VARIANTS);
    expect(await count(env, 'experiments')).toBe(N_VARIANTS);
    // exactly one dimension varied across the group
    const dims = await env.DB.prepare('SELECT DISTINCT dimension FROM drafts').all<{ dimension: string }>();
    expect(dims.results?.length).toBe(1);

    // [3] render
    const renderMsgs = ctx.qRender.drain();
    expect(renderMsgs.length).toBe(N_VARIANTS);
    for (const m of renderMsgs) expect(await renderDraft(env, m.draftId)).toBe('done');
    expect(await count(env, 'assets')).toBe(N_VARIANTS);

    // [4] dispatch — API mode (copy-paste off): straight to scheduled then post
    for (const m of ctx.qSchedule.drain()) expect(await schedulePost(env, m.draftId, T0)).toBe('created');
    expect(await count(env, 'posts')).toBe(N_VARIANTS);
    const scheduled = await env.DB.prepare("SELECT COUNT(*) AS c FROM posts WHERE status='scheduled'").first<{ c: number }>();
    expect(scheduled?.c).toBe(N_VARIANTS);

    const tally = await dispatchDue(env, T1);
    expect(tally.posted).toBe(N_VARIANTS);
    const posted = await env.DB.prepare("SELECT COUNT(*) AS c FROM posts WHERE status='posted' AND external_id IS NOT NULL").first<{ c: number }>();
    expect(posted?.c).toBe(N_VARIANTS);

    // [5] pulse — snapshots at t+1h/6h/24h/72h for every post
    const pulse = await runPulse(env, T2);
    expect(pulse.snapshots).toBe(N_VARIANTS * 4);
    expect(await count(env, 'metrics')).toBe(N_VARIANTS * 4);
    for (const off of [1, 6, 24, 72]) {
      const c = await env.DB.prepare('SELECT COUNT(*) AS c FROM metrics WHERE t_offset = ?').bind(off).first<{ c: number }>();
      expect(c?.c).toBe(N_VARIANTS);
    }
    // learnings updated from 24h outcomes
    expect(await count(env, 'learnings')).toBeGreaterThanOrEqual(1);
    const belief = await env.DB.prepare('SELECT n, mean FROM learnings LIMIT 1').first<{ n: number; mean: number }>();
    expect(belief?.n).toBeGreaterThanOrEqual(1);
    expect(belief?.mean).toBeGreaterThan(0);

    // [6] harvest — engagers deduped, enriched, ICP scored
    const harvest = await runHarvest(env, T2 + 60_000);
    expect(harvest.engagersSeen).toBeGreaterThanOrEqual(1);
    expect(await count(env, 'engagers')).toBeGreaterThanOrEqual(1);
    expect(await count(env, 'leads')).toBeGreaterThanOrEqual(1);
    const lead = await env.DB.prepare("SELECT * FROM leads WHERE status='qualified' ORDER BY icp_score DESC LIMIT 1").first<{
      icp_score: number;
      confidence: number;
      source: string;
    }>();
    expect(lead).not.toBeNull();
    expect(lead!.icp_score).toBeGreaterThanOrEqual(0.6);
    expect(lead!.source).toBeTruthy(); // provenance recorded (privacy requirement)
    expect(ctx.qOutbound.msgs.length).toBeGreaterThanOrEqual(1);

    // final acceptance snapshot: every table populated
    const counts = await allCounts(env);
    expect(counts['signals']).toBeGreaterThanOrEqual(1);
    expect(counts['drafts']).toBe(4);
    expect(counts['assets']).toBe(4);
    expect(counts['posts']).toBe(4);
    expect(counts['metrics']).toBe(16);
    expect(counts['experiments']).toBe(4);
    expect(counts['learnings']).toBeGreaterThanOrEqual(1);
    expect(counts['leads']).toBeGreaterThanOrEqual(1);
  });

  it('dispatch cannot exceed the governor budget: 1/hr config posts exactly one of four due posts', async () => {
    const ctx = makeCtx();
    const { env } = ctx;
    await resetDb(env);
    await setTightRates(env, 1, 2);
    await enableApiPublish(env);
    // fresh hour/day buckets, away from the previous test's governor state
    const tDispatch = T1 + 26 * 3_600_000;

    await runScout(env, T0);
    const msg = ctx.qIdeate.msgs[0]!;
    await forgeSignal(env, msg.signalId, T0);
    for (const m of ctx.qRender.drain()) await renderDraft(env, m.draftId);
    for (const m of ctx.qSchedule.drain()) await schedulePost(env, m.draftId, T0);

    const tally = await dispatchDue(env, tDispatch);
    expect(tally.posted).toBe(1); // one slot granted...
    expect(tally.deferred).toBe(3); // ...everything else denied by the DO and pushed out
    const deferred = await env.DB.prepare("SELECT scheduled_at FROM posts WHERE status='scheduled'").all<{ scheduled_at: number }>();
    for (const row of deferred.results ?? []) expect(row.scheduled_at).toBeGreaterThan(tDispatch);
  });

  it('copy-paste studio mode: posts land in queue; mark-posted tracks without API publish', async () => {
    const ctx = makeCtx();
    const { env } = ctx;
    await resetDb(env);
    await setGenerousRates(env);
    await enableCopyPaste(env);

    await runScout(env, T0);
    await forgeSignal(env, ctx.qIdeate.msgs[0]!.signalId, T0);
    for (const m of ctx.qRender.drain()) await renderDraft(env, m.draftId);
    for (const m of ctx.qSchedule.drain()) await schedulePost(env, m.draftId, T0);

    const pending = await env.DB.prepare("SELECT id FROM posts WHERE status='pending_review'").all<{ id: string }>();
    expect(pending.results?.length).toBe(N_VARIANTS);
    // dispatch must not API-publish in copy-paste mode
    const tally = await dispatchDue(env, T1);
    expect(tally.posted).toBe(0);
    const still = await env.DB.prepare("SELECT COUNT(*) AS c FROM posts WHERE status='pending_review'").first<{ c: number }>();
    expect(still?.c).toBe(N_VARIANTS);

    const res = await markPosted(env, { postId: pending.results![0]!.id, permalink: 'https://facebook.com/mock/1' });
    expect(res.status).toBe(200);
    const posted = await env.DB.prepare("SELECT COUNT(*) AS c FROM posts WHERE status='posted'").first<{ c: number }>();
    expect(posted?.c).toBe(1);
  });
});
