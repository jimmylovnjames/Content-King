import { alert } from '../../../shared/alert';
import { healthResponse, log } from '../../../shared/log';
import { preflight } from '../../../shared/preflight';
import { forgetLead, runHarvest, type ForgetRequest } from './stage';
import { isMock, type Env, type LeadRow, type OutboundMsg } from '../../../shared/types';

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/health') return healthResponse(env.VERSION);
    if (url.pathname === '/preflight') return Response.json(await preflight(env, 'harvest'));
    if (url.pathname === '/run' && req.method === 'POST') {
      const out = await runHarvest(env);
      return Response.json(out);
    }
    if (url.pathname === '/leads/forget' && req.method === 'POST') {
      const body = (await req.json()) as ForgetRequest;
      const out = await forgetLead(env, body);
      return Response.json({ ok: true, deleted: out });
    }
    return new Response('not found', { status: 404 });
  },

  async scheduled(_ctrl: ScheduledController, env: Env): Promise<void> {
    const start = Date.now();
    try {
      await runHarvest(env);
    } catch (e) {
      log({ lvl: 'error', stage: 'harvest.cron', ms: Date.now() - start, err: String(e) });
      throw e;
    }
  },

  /** Outbound queue consumer: hand qualified leads to the CRM/outreach hook. */
  async queue(batch: MessageBatch<OutboundMsg>, env: Env): Promise<void> {
    for (const msg of batch.messages) {
      try {
        const lead = await env.DB.prepare('SELECT * FROM leads WHERE id = ?').bind(msg.body.leadId).first<LeadRow>();
        if (!lead) {
          msg.ack(); // deleted (e.g. via /leads/forget) — nothing to do
          continue;
        }
        if (isMock(env) || !env.OUTBOUND_WEBHOOK_URL) {
          log({ lvl: 'info', stage: 'harvest.outbound', entity_id: lead.id, mock: true, icp_score: lead.icp_score });
        } else {
          // Any outreach built on this MUST include an unsubscribe path (see RUNBOOK).
          const res = await fetch(env.OUTBOUND_WEBHOOK_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ...lead, compliance: { unsubscribe_required: true, forget_endpoint: '/leads/forget' } }),
          });
          if (!res.ok) throw new Error(`outbound webhook http ${res.status}`);
        }
        // Idempotent status move: only transitions qualified -> contacted once.
        await env.DB.prepare("UPDATE leads SET status='contacted' WHERE id = ? AND status='qualified'").bind(lead.id).run();
        msg.ack();
      } catch (e) {
        log({ lvl: 'error', stage: 'harvest.outbound', entity_id: msg.body.leadId, err: String(e) });
        msg.retry();
      }
    }
    if (batch.messages.length > 0) {
      await alert(env, 'content-engine: qualified leads', `${batch.messages.length} lead(s) pushed to outbound.`, {
        fields: { leads: batch.messages.length },
      });
    }
  },
} satisfies ExportedHandler<Env, OutboundMsg>;
