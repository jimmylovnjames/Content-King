import { healthResponse, log } from '../../../shared/log';
import { dashboard } from './dashboard';
import { runPulse } from './stage';
import type { Env } from '../../../shared/types';

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/health') return healthResponse(env.VERSION);
    if (url.pathname === '/dashboard' || url.pathname === '/') return dashboard(env);
    if (url.pathname === '/run' && req.method === 'POST') {
      const out = await runPulse(env);
      return Response.json(out);
    }
    return new Response('not found', { status: 404 });
  },

  async scheduled(_ctrl: ScheduledController, env: Env): Promise<void> {
    const start = Date.now();
    try {
      await runPulse(env);
    } catch (e) {
      log({ lvl: 'error', stage: 'pulse.cron', ms: Date.now() - start, err: String(e) });
      throw e;
    }
  },
} satisfies ExportedHandler<Env>;
