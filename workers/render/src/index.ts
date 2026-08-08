import { healthResponse, log } from '../../../shared/log';
import { preflight } from '../../../shared/preflight';
import { renderDraft } from './stage';
import type { Env, RenderMsg } from '../../../shared/types';

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/health') return healthResponse(env.VERSION);
    if (url.pathname === '/preflight') return Response.json(await preflight(env, 'render'));
    return new Response('not found', { status: 404 });
  },

  async queue(batch: MessageBatch<RenderMsg>, env: Env): Promise<void> {
    for (const msg of batch.messages) {
      const start = Date.now();
      try {
        const outcome = await renderDraft(env, msg.body.draftId);
        if (outcome === 'budget_stop') msg.retry({ delaySeconds: 3600 });
        else if (outcome === 'paused') msg.retry({ delaySeconds: 300 });
        else msg.ack();
        log({ lvl: 'info', stage: 'render.msg', entity_id: msg.body.draftId, ms: Date.now() - start, outcome });
      } catch (e) {
        log({ lvl: 'error', stage: 'render.msg', entity_id: msg.body.draftId, ms: Date.now() - start, err: String(e) });
        msg.retry();
      }
    }
  },
} satisfies ExportedHandler<Env, RenderMsg>;
