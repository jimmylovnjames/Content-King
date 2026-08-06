import { healthResponse, log } from '../../../shared/log';
import { sha256Hex } from '../../../shared/util';
import { approvePost, dispatchDue, rejectPost, schedulePost } from './stage';
import { RateGovernorDO } from './governor';
import { isMock, type DraftRow, type Env, type PostRow, type ScheduleMsg } from '../../../shared/types';

export { RateGovernorDO };

/** Constant-time-ish token check: compare digests, not raw strings. */
async function tokenOk(env: Env, given: string | null): Promise<boolean> {
  if (!env.REVIEW_TOKEN) return isMock(env); // no token configured: only allow in mock
  if (!given) return false;
  return (await sha256Hex(given)) === (await sha256Hex(env.REVIEW_TOKEN));
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function reviewPage(env: Env, token: string): Promise<Response> {
  const rows = await env.DB.prepare(
    `SELECT p.id, p.platform, p.scheduled_at, d.hook, d.body, d.cta, d.angle
     FROM posts p JOIN drafts d ON d.id = p.draft_id
     WHERE p.status = 'pending_review' ORDER BY p.scheduled_at LIMIT 50`
  ).all<PostRow & DraftRow>();
  const items = (rows.results ?? [])
    .map(
      (r) => `<li class="card">
  <div class="meta">${esc(r.platform)} · ${esc(r.angle)} · due ${new Date(r.scheduled_at).toISOString().slice(0, 16)}Z</div>
  <strong>${esc(r.hook)}</strong>
  <p>${esc(r.body)}</p>
  <p class="cta">${esc(r.cta)}</p>
  <div class="actions">
    <a class="approve" href="/approve?id=${r.id}&token=${encodeURIComponent(token)}">Approve</a>
    <a class="reject" href="/reject?id=${r.id}&token=${encodeURIComponent(token)}">Reject</a>
  </div>
</li>`
    )
    .join('\n');
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Review queue</title><style>
body{font-family:system-ui,sans-serif;margin:0;padding:16px;background:#0f172a;color:#f8fafc}
ul{list-style:none;padding:0}.card{background:#1e293b;border-radius:12px;padding:16px;margin-bottom:12px}
.meta{color:#94a3b8;font-size:12px;margin-bottom:8px}.cta{color:#7dd3fc}
.actions a{display:inline-block;padding:10px 18px;border-radius:8px;text-decoration:none;margin-right:8px;font-weight:700}
.approve{background:#16a34a;color:#fff}.reject{background:#dc2626;color:#fff}
</style></head><body><h2>Pending review (${rows.results?.length ?? 0})</h2><ul>${items || '<li>Nothing pending.</li>'}</ul></body></html>`;
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } });
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/health') return healthResponse(env.VERSION);

    const token = url.searchParams.get('token');
    if (url.pathname === '/review' || url.pathname === '/approve' || url.pathname === '/reject') {
      if (!(await tokenOk(env, token))) return new Response('forbidden', { status: 403 });
    }
    if (url.pathname === '/review') return reviewPage(env, token ?? '');
    if (url.pathname === '/approve') {
      const id = url.searchParams.get('id') ?? '';
      const ok = await approvePost(env, id);
      log({ lvl: 'info', stage: 'dispatch.review', entity_id: id, action: 'approve', ok });
      return new Response(ok ? 'approved ✔' : 'not pending', { headers: { 'content-type': 'text/plain' } });
    }
    if (url.pathname === '/reject') {
      const id = url.searchParams.get('id') ?? '';
      const ok = await rejectPost(env, id);
      log({ lvl: 'info', stage: 'dispatch.review', entity_id: id, action: 'reject', ok });
      return new Response(ok ? 'rejected ✖' : 'not pending', { headers: { 'content-type': 'text/plain' } });
    }
    return new Response('not found', { status: 404 });
  },

  async queue(batch: MessageBatch<ScheduleMsg>, env: Env): Promise<void> {
    for (const msg of batch.messages) {
      const start = Date.now();
      try {
        const outcome = await schedulePost(env, msg.body.draftId);
        // 'missing' = asset not written yet (queue raced render) → redeliver
        if (outcome === 'missing') msg.retry({ delaySeconds: 60 });
        else msg.ack();
        log({ lvl: 'info', stage: 'dispatch.msg', entity_id: msg.body.draftId, ms: Date.now() - start, outcome });
      } catch (e) {
        log({ lvl: 'error', stage: 'dispatch.msg', entity_id: msg.body.draftId, ms: Date.now() - start, err: String(e) });
        msg.retry();
      }
    }
  },

  async scheduled(_ctrl: ScheduledController, env: Env): Promise<void> {
    await dispatchDue(env);
  },
} satisfies ExportedHandler<Env, ScheduleMsg>;
