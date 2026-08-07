import { describe, expect, it } from 'vitest';
import { runScout } from '../workers/scout/src/stage';
import { forgeSignal } from '../workers/forge/src/stage';
import { renderDraft } from '../workers/render/src/stage';
import { approvePost, dispatchDue, schedulePost } from '../workers/dispatch/src/stage';
import { runPulse } from '../workers/pulse/src/stage';
import { runHarvest } from '../workers/harvest/src/stage';
import { allCounts, enableApiPublish, makeCtx, resetDb, setGenerousRates } from './helpers';

const T0 = Date.UTC(2026, 0, 5, 10, 0, 0);
const T1 = T0 + 48 * 3_600_000;
const T2 = T1 + 73 * 3_600_000;

describe('idempotency: replaying any message creates zero duplicate rows', () => {
  it('every stage is safe to run twice on the same input', async () => {
    const ctx = makeCtx();
    const { env } = ctx;
    await resetDb(env);
    await setGenerousRates(env);
    await enableApiPublish(env);

    // run the whole loop once
    await runScout(env, T0);
    const ideate = [...ctx.qIdeate.msgs];
    for (const m of ideate) await forgeSignal(env, m.signalId, T0);
    const renders = ctx.qRender.drain();
    for (const m of renders) await renderDraft(env, m.draftId);
    const schedules = ctx.qSchedule.drain();
    for (const m of schedules) await schedulePost(env, m.draftId, T0);
    const pending = await env.DB.prepare("SELECT id FROM posts WHERE status='pending_review'").all<{ id: string }>();
    for (const p of pending.results ?? []) await approvePost(env, p.id);
    // dispatch caps each cron tick at 10 posts — run it like cron until drained
    for (let t = await dispatchDue(env, T1); t.posted + t.recovered > 0; t = await dispatchDue(env, T1));
    await runPulse(env, T2);
    await runHarvest(env, T2 + 60_000);

    const before = await allCounts(env);
    expect(before['drafts']).toBeGreaterThan(0);
    expect(before['posts']).toBeGreaterThan(0);
    expect(before['metrics']).toBeGreaterThan(0);
    expect(before['leads']).toBeGreaterThan(0);

    // REPLAY every stage with identical inputs
    await runScout(env, T0);
    for (const m of ideate) expect(await forgeSignal(env, m.signalId, T0)).toBe('done');
    for (const m of renders) expect(await renderDraft(env, m.draftId)).toBe('done');
    for (const m of schedules) expect(await schedulePost(env, m.draftId, T0)).toBe('exists');
    await dispatchDue(env, T1); // nothing scheduled -> no-op
    await runPulse(env, T2); //   snapshots exist -> no-op
    await runHarvest(env, T2 + 60_000); // engagers upserted, no new rows

    const after = await allCounts(env);
    expect(after).toEqual(before);

    // posted posts were not re-posted: external ids are unique and unchanged
    const dupes = await env.DB.prepare(
      'SELECT external_id, COUNT(*) AS c FROM posts WHERE external_id IS NOT NULL GROUP BY external_id HAVING c > 1'
    ).all();
    expect(dupes.results?.length ?? 0).toBe(0);
  });
});
