import { healthResponse, log } from '../../../shared/log';
import { renderDraft } from './stage';
import type { Env, RenderMsg } from '../../../shared/types';

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    if (new URL(req.url).pathname === '/health') return healthResponse(env.VERSION);
    return new Response('not found', { status: 404 });
  },

  async queue(batch: MessageBatch<RenderMsg>, env: Env): Promise<void> {
    for (const msg of batch.messages) {
      const start = Date.now();
      try {
        const outcome = await renderDraft(env, msg.body.draftId);
        if (outcome === 'budget_stop') msg.retry({ delaySeconds: 3600 });
        else msg.ack();
        log({ lvl: 'info', stage: 'render.msg', entity_id: msg.body.draftId, ms: Date.now() - start, outcome });
      } catch (e) {
        log({ lvl: 'error', stage: 'render.msg', entity_id: msg.body.draftId, ms: Date.now() - start, err: String(e) });
        msg.retry();
      }
    }
  },
} satisfies ExportedHandler<Env, RenderMsg>;
