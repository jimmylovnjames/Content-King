import { log } from '../log';
import { caption, type PlatformAdapter, type PublishResult, type RawComment, type RawEngager } from './adapter';
import type { AssetRow, DraftRow, Env, MetricsSnapshot, PostRow } from '../types';

/**
 * Facebook Page publishing via the Graph API (official API only).
 * Needs a Page access token with pages_manage_posts + pages_read_engagement.
 * Works in dev mode for pages you admin; wider permissions need App Review.
 */
const G = 'https://graph.facebook.com/v23.0';

interface FbError {
  error?: { message?: string; code?: number };
}

function requireFb(env: Env): { pageId: string; token: string } {
  if (!env.FB_PAGE_ID || !env.FB_PAGE_ACCESS_TOKEN) {
    throw new Error('FB_PAGE_ID / FB_PAGE_ACCESS_TOKEN missing (see SECRETS.md) and MOCK!=1');
  }
  return { pageId: env.FB_PAGE_ID, token: env.FB_PAGE_ACCESS_TOKEN };
}

async function gfetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const body = (await res.json()) as T & FbError;
  if (!res.ok || body.error) {
    const code = body.error?.code ?? res.status;
    // Preserve status so dispatch can classify ambiguous failures (5xx).
    throw new Error(`fb ${code}: ${body.error?.message ?? res.statusText} [http ${res.status}]`);
  }
  return body;
}

export const facebookAdapter: PlatformAdapter = {
  platform: 'facebook',

  async publish(env: Env, _post: PostRow, draft: DraftRow, asset: AssetRow, mediaUrl: string): Promise<PublishResult> {
    const { pageId, token } = requireFb(env);
    const text = caption(draft);
    let externalId: string;
    if (asset.kind === 'image' || asset.kind === 'thumb') {
      const body = new URLSearchParams({ url: mediaUrl, caption: text, access_token: token });
      const r = await gfetch<{ id: string; post_id?: string }>(`${G}/${pageId}/photos`, { method: 'POST', body });
      externalId = r.post_id ?? r.id;
    } else {
      // ASSUMPTION: video upload uses the simple file_url flow (fine for short clips <1GB).
      const body = new URLSearchParams({ file_url: mediaUrl, description: text, access_token: token });
      const r = await gfetch<{ id: string }>(`${G}/${pageId}/videos`, { method: 'POST', body });
      externalId = r.id;
    }
    let permalink = `https://www.facebook.com/${externalId}`;
    try {
      const p = await gfetch<{ permalink_url?: string }>(`${G}/${externalId}?fields=permalink_url&access_token=${token}`);
      if (p.permalink_url) permalink = p.permalink_url;
    } catch (e) {
      log({ lvl: 'warn', stage: 'dispatch.fb', err: `permalink lookup failed: ${String(e)}` });
    }
    return { externalId, permalink };
  },

  async lookupExisting(env: Env, _post: PostRow, draft: DraftRow): Promise<string | null> {
    // Graph API has no idempotency keys: match the exact caption in recent posts.
    const { pageId, token } = requireFb(env);
    const r = await gfetch<{ data: { id: string; message?: string }[] }>(
      `${G}/${pageId}/posts?fields=id,message&limit=25&access_token=${token}`
    );
    const text = caption(draft);
    return r.data.find((p) => p.message === text)?.id ?? null;
  },

  async fetchMetrics(env: Env, post: PostRow, _tOffsetHours: number): Promise<MetricsSnapshot> {
    const { token } = requireFb(env);
    const id = post.external_id;
    if (!id) throw new Error('post has no external_id');
    const fields = 'shares,likes.summary(true).limit(0),comments.summary(true).limit(0)';
    const base = await gfetch<{
      shares?: { count?: number };
      likes?: { summary?: { total_count?: number } };
      comments?: { summary?: { total_count?: number } };
    }>(`${G}/${id}?fields=${encodeURIComponent(fields)}&access_token=${token}`);
    let impressions = 0;
    let clicks = 0;
    try {
      const ins = await gfetch<{ data: { name: string; values: { value: number }[] }[] }>(
        `${G}/${id}/insights?metric=post_impressions,post_clicks&access_token=${token}`
      );
      for (const m of ins.data) {
        const v = m.values[0]?.value ?? 0;
        if (m.name === 'post_impressions') impressions = v;
        if (m.name === 'post_clicks') clicks = v;
      }
    } catch (e) {
      log({ lvl: 'warn', stage: 'pulse.fb', entity_id: post.id, err: `insights unavailable: ${String(e)}` });
    }
    return {
      impressions,
      views: impressions,
      likes: base.likes?.summary?.total_count ?? 0,
      comments: base.comments?.summary?.total_count ?? 0,
      shares: base.shares?.count ?? 0,
      saves: 0, // Facebook does not expose saves via the Graph API
      ctr: impressions > 0 ? Number((clicks / impressions).toFixed(4)) : 0,
      watch_pct: 0,
    };
  },

  async fetchEngagers(env: Env, post: PostRow): Promise<RawEngager[]> {
    const { token } = requireFb(env);
    const id = post.external_id;
    if (!id) return [];
    // Commenters are the richest legally-available engager source on FB.
    const r = await gfetch<{ data: { from?: { id: string; name: string } }[] }>(
      `${G}/${id}/comments?fields=from&limit=100&access_token=${token}`
    );
    const out: RawEngager[] = [];
    for (const c of r.data) {
      if (c.from) out.push({ externalUid: c.from.id, handle: c.from.name, displayName: c.from.name });
    }
    return out;
  },

  async fetchComments(env: Env, post: PostRow): Promise<RawComment[]> {
    const { pageId, token } = requireFb(env);
    const id = post.external_id;
    if (!id) return [];
    const r = await gfetch<{
      data: { id: string; from?: { id: string; name: string }; message?: string; created_time?: string }[];
    }>(`${G}/${id}/comments?fields=id,from,message,created_time&limit=100&access_token=${token}`);
    return r.data
      .filter((c) => c.message)
      .map((c) => ({
        externalCommentId: c.id,
        authorUid: c.from?.id ?? 'unknown',
        authorHandle: c.from?.name ?? 'unknown',
        text: c.message ?? '',
        createdAt: c.created_time ? Date.parse(c.created_time) : null,
        isOwn: c.from?.id === pageId,
      }));
  },

  async postReply(env: Env, _post: PostRow, externalCommentId: string, text: string): Promise<{ externalId: string }> {
    const { token } = requireFb(env);
    const body = new URLSearchParams({ message: text, access_token: token });
    const r = await gfetch<{ id: string }>(`${G}/${externalCommentId}/comments`, { method: 'POST', body });
    return { externalId: r.id };
  },
};
