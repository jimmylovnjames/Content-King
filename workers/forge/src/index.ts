import { healthResponse, log } from '../../../shared/log';
import { preflight } from '../../../shared/preflight';
import { forgeSignal } from './stage';
import type { Env, IdeateMsg } from '../../../shared/types';

const BUDGET_RETRY_DELAY_S = 3600;
const PAUSE_RETRY_DELAY_S = 300;

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/health') return healthResponse(env.VERSION);
    if (url.pathname === '/preflight') return Response.json(await preflight(env, 'forge'));
    return new Response('not found', { status: 404 });
  },

  async queue(batch: MessageBatch<IdeateMsg>, env: Env): Promise<void> {
    for (const msg of batch.messages) {
      const start = Date.now();
      try {
        const outcome = await forgeSignal(env, msg.body.signalId);
        if (outcome === 'budget_stop') {
          msg.retry({ delaySeconds: BUDGET_RETRY_DELAY_S });
        } else if (outcome === 'paused') {
          msg.retry({ delaySeconds: PAUSE_RETRY_DELAY_S });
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
