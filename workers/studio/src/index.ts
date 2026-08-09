import { healthResponse } from '../../../shared/log';
import { preflight } from '../../../shared/preflight';
import type { Env } from '../../../shared/types';
import { studioOk, tokenFrom } from './auth';
import * as api from './api';
import * as pages from './pages';

async function readJson(req: Request): Promise<Record<string, unknown>> {
  try {
    return (await req.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/health') return healthResponse(env.VERSION);
    if (url.pathname === '/preflight') return Response.json(await preflight(env, 'studio'));

    const token = tokenFrom(req, url);
    const authed = await studioOk(env, token);

    // Public read of overview in MOCK; writes always need auth (or MOCK without token).
    const needsAuth = req.method !== 'GET' || url.pathname.startsWith('/api/');
    if (needsAuth && !authed) return new Response('forbidden — set STUDIO_TOKEN / pass ?token=', { status: 403 });
    if (!authed && !env.MOCK) return new Response('forbidden', { status: 403 });

    if (req.method === 'GET') {
      if (url.pathname === '/' || url.pathname === '/dashboard') return pages.overview(env, token ?? '');
      if (url.pathname === '/queue') return pages.queuePage(env, token ?? '');
      if (url.pathname === '/campaigns') return pages.campaignsPage(env, token ?? '');
      if (url.pathname === '/products') return pages.productsPage(env, token ?? '');
      if (url.pathname === '/inbox') return pages.inboxPage(env, token ?? '');
      if (url.pathname === '/analytics') return pages.analyticsPage(env, token ?? '');
      if (url.pathname === '/api/sync/pull') return api.syncPull(env);
    }

    if (req.method === 'POST') {
      const body = await readJson(req);
      if (url.pathname === '/api/mark-posted') return api.markPosted(env, body as { postId?: string; permalink?: string });
      if (url.pathname === '/api/reject-post') return api.rejectPost(env, body as { postId?: string });
      if (url.pathname === '/api/mark-replied') return api.markReplied(env, body as { replyId?: string });
      if (url.pathname === '/api/reject-reply') return api.rejectReply(env, body as { replyId?: string });
      if (url.pathname === '/api/campaigns/create') return api.createCampaign(env, body as Record<string, string>);
      if (url.pathname === '/api/campaigns/update') return api.updateCampaign(env, body as Record<string, string>);
      if (url.pathname === '/api/products/create') return api.createProduct(env, body as Record<string, string>);
      if (url.pathname === '/api/products/update') return api.updateProduct(env, body as Record<string, string>);
      if (url.pathname === '/api/mode') return api.setMode(env, body as { jimmyJames?: string; autoEngage?: string });
      if (url.pathname === '/api/comments/ingest') return api.ingestComment(env, body as { postId?: string; authorHandle?: string; text?: string });
      if (url.pathname === '/api/metrics') return api.saveMetrics(env, body);
      if (url.pathname === '/api/sync/push') return api.syncPush(env, body as { suggestions?: { commentId: string; text: string; model?: string }[] });
    }

    return new Response('not found', { status: 404 });
  },
} satisfies ExportedHandler<Env>;
