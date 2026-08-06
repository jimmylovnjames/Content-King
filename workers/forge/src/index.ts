import { healthResponse, log } from '../../../shared/log';
import { forgeSignal } from './stage';
import type { Env, IdeateMsg } from '../../../shared/types';

const BUDGET_RETRY_DELAY_S = 3600;

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    if (new URL(req.url).pathname === '/health') return healthResponse(env.VERSION);
    return new Response('not found', { status: 404 });
  },

  async queue(batch: MessageBatch<IdeateMsg>, env: Env): Promise<void> {
    for (const msg of batch.messages) {
      const start = Date.now();
      try {
        const outcome = await forgeSignal(env, msg.body.signalId);
        if (outcome === 'budget_stop') {
          msg.retry({ delaySeconds: BUDGET_RETRY_DELAY_S });
        } else {
          msg.ack();
        }
        log({ lvl: 'info', stage: 'forge.msg', entity_id: msg.body.signalId, ms: Date.now() - start, outcome });
      } catch (e) {
        log({ lvl: 'error', stage: 'forge.msg', entity_id: msg.body.signalId, ms: Date.now() - start, err: String(e) });
        msg.retry();
      }
    }
  },
} satisfies ExportedHandler<Env, IdeateMsg>;
