import { reviewTokenOk } from '../../../shared/auth';
import { healthResponse, log } from '../../../shared/log';
import { preflight } from '../../../shared/preflight';
import { approveReply, rejectReply, runEngage } from './stage';
import type { CommentRow, Env, ReplyRow } from '../../../shared/types';

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function reviewPage(env: Env, token: string): Promise<Response> {
  const rows = await env.DB.prepare(
    `SELECT r.id, r.platform, r.text, c.author_handle, c.text AS comment_text, c.classification
     FROM replies r JOIN comments c ON c.id = r.comment_id
     WHERE r.status = 'pending_review' ORDER BY r.created_at LIMIT 50`
  ).all<ReplyRow & Pick<CommentRow, 'author_handle' | 'classification'> & { comment_text: string }>();
  const items = (rows.results ?? [])
    .map(
      (r) => `<li class="card">
  <div class="meta">${esc(r.platform)} · ${esc(r.classification)} · @${esc(r.author_handle)}</div>
  <p class="them">“${esc(r.comment_text)}”</p>
  <p class="us">↳ ${esc(r.text)}</p>
  <div class="actions">
    <a class="approve" href="/approve?id=${r.id}&token=${encodeURIComponent(token)}">Send</a>
    <a class="reject" href="/reject?id=${r.id}&token=${encodeURIComponent(token)}">Discard</a>
  </div>
</li>`
    )
    .join('\n');
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Reply review</title><style>
body{font-family:system-ui,sans-serif;margin:0;padding:16px;background:#0f172a;color:#f8fafc}
ul{list-style:none;padding:0}.card{background:#1e293b;border-radius:12px;padding:16px;margin-bottom:12px}
.meta{color:#94a3b8;font-size:12px;margin-bottom:8px}.them{color:#cbd5e1}.us{color:#7dd3fc}
.actions a{display:inline-block;padding:10px 18px;border-radius:8px;text-decoration:none;margin-right:8px;font-weight:700}
.approve{background:#16a34a;color:#fff}.reject{background:#dc2626;color:#fff}
</style></head><body><h2>Pending replies (${rows.results?.length ?? 0})</h2><ul>${items || '<li>Nothing pending.</li>'}</ul></body></html>`;
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } });
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/health') return healthResponse(env.VERSION);
    if (url.pathname === '/preflight') return Response.json(await preflight(env, 'engage'));
    if (url.pathname === '/run' && req.method === 'POST') {
      const out = await runEngage(env);
      return Response.json(out);
    }

    const token = url.searchParams.get('token');
    if (url.pathname === '/review' || url.pathname === '/approve' || url.pathname === '/reject') {
      if (!(await reviewTokenOk(env, token))) return new Response('forbidden', { status: 403 });
    }
    if (url.pathname === '/review') return reviewPage(env, token ?? '');
    if (url.pathname === '/approve') {
      const id = url.searchParams.get('id') ?? '';
      const ok = await approveReply(env, id);
      log({ lvl: 'info', stage: 'engage.review', entity_id: id, action: 'approve', ok });
      return new Response(ok ? 'reply queued ✔' : 'not pending', { headers: { 'content-type': 'text/plain' } });
    }
    if (url.pathname === '/reject') {
      const id = url.searchParams.get('id') ?? '';
      const ok = await rejectReply(env, id);
      log({ lvl: 'info', stage: 'engage.review', entity_id: id, action: 'reject', ok });
      return new Response(ok ? 'discarded ✖' : 'not pending', { headers: { 'content-type': 'text/plain' } });
    }
    return new Response('not found', { status: 404 });
  },

  async scheduled(_ctrl: ScheduledController, env: Env): Promise<void> {
    const start = Date.now();
    try {
      await runEngage(env);
    } catch (e) {
      log({ lvl: 'error', stage: 'engage.cron', ms: Date.now() - start, err: String(e) });
      throw e;
    }
  },
} satisfies ExportedHandler<Env>;
