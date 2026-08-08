import { healthResponse, log } from '../../../shared/log';
import { preflight } from '../../../shared/preflight';
import { runScout } from './stage';
import type { Env } from '../../../shared/types';

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/health') return healthResponse(env.VERSION);
    if (url.pathname === '/preflight') return Response.json(await preflight(env, 'scout'));
    if (url.pathname === '/run' && req.method === 'POST') {
      // manual trigger for local dev: wrangler dev then POST /run
      const out = await runScout(env);
      return Response.json(out);
    }
    return new Response('not found', { status: 404 });
  },

  async scheduled(_ctrl: ScheduledController, env: Env): Promise<void> {
    const start = Date.now();
    try {
      await runScout(env);
    } catch (e) {
      log({ lvl: 'error', stage: 'scout.cron', ms: Date.now() - start, err: String(e) });
      throw e;
    }
  },
} satisfies ExportedHandler<Env>;
