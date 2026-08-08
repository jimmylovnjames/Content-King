import { healthResponse, log } from '../../../shared/log';
import { preflight } from '../../../shared/preflight';
import { reviewTokenOk } from '../../../shared/auth';
import { apiFunnel, apiLeaderboard, apiProducts, apiSpend, apiSummary } from './api';
import { dashboard } from './dashboard';
import { maybeSendDigest, sendDigest } from './digest';
import { runPulse } from './stage';
import type { Env } from '../../../shared/types';

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/health') return healthResponse(env.VERSION);
    if (url.pathname === '/preflight') return Response.json(await preflight(env, 'pulse'));
    if (url.pathname === '/dashboard' || url.pathname === '/') return dashboard(env);

    // Read-only analytics JSON API.
    if (url.pathname === '/api/summary') return apiSummary(env);
    if (url.pathname === '/api/leaderboard') return apiLeaderboard(env);
    if (url.pathname === '/api/funnel') return apiFunnel(env);
    if (url.pathname === '/api/products') return apiProducts(env);
    if (url.pathname === '/api/spend') return apiSpend(env);

    if (url.pathname === '/run' && req.method === 'POST') {
      const out = await runPulse(env);
      return Response.json(out);
    }
    // Manually trigger the digest (token-guarded; open in MOCK for local dev).
    if (url.pathname === '/digest' && req.method === 'POST') {
      if (!(await reviewTokenOk(env, url.searchParams.get('token')))) return new Response('forbidden', { status: 403 });
      return Response.json(await sendDigest(env));
    }
    return new Response('not found', { status: 404 });
  },

  async scheduled(_ctrl: ScheduledController, env: Env): Promise<void> {
    const start = Date.now();
    try {
      await runPulse(env);
      await maybeSendDigest(env);
    } catch (e) {
      log({ lvl: 'error', stage: 'pulse.cron', ms: Date.now() - start, err: String(e) });
      throw e;
    }
  },
} satisfies ExportedHandler<Env>;
