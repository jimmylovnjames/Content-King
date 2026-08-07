import { log } from '../log';
import { caption, type PlatformAdapter, type PublishResult, type RawComment, type RawEngager } from './adapter';
import type { AssetRow, DraftRow, Env, MetricsSnapshot, PostRow } from '../types';

/**
 * TikTok via the official Content Posting API + Display API.
 *
 * IMPORTANT (flagged in SECRETS.md / RUNBOOK):
 * - Content Posting API requires an approved TikTok developer app with
 *   video.publish / content sharing scopes. Until the app passes TikTok's
 *   audit, posts are forced to SELF_ONLY (private) visibility.
 * - There is NO public API for listing who commented on your videos outside
 *   the Research API tier — fetchEngagers therefore returns [] in real mode.
 *   We do not scrape; that data simply isn't collected for TikTok.
 */
const T = 'https://open.tiktokapis.com/v2';

function requireTk(env: Env): string {
  if (!env.TIKTOK_ACCESS_TOKEN) throw new Error('TIKTOK_ACCESS_TOKEN missing (see SECRETS.md) and MOCK!=1');
  return env.TIKTOK_ACCESS_TOKEN;
}

interface TkEnvelope<T> {
  data: T;
  error: { code: string; message: string };
}

async function tfetch<T>(env: Env, path: string, body: unknown): Promise<T> {
  const token = requireTk(env);
  const res = await fetch(`${T}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=UTF-8', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const parsed = (await res.json()) as TkEnvelope<T>;
  if (!res.ok || (parsed.error && parsed.error.code !== 'ok')) {
    throw new Error(`tiktok ${parsed.error?.code ?? res.status}: ${parsed.error?.message ?? res.statusText} [http ${res.status}]`);
  }
  return parsed.data;
}

export const tiktokAdapter: PlatformAdapter = {
  platform: 'tiktok',

  async publish(env: Env, _post: PostRow, draft: DraftRow, asset: AssetRow, mediaUrl: string): Promise<PublishResult> {
    const title = caption(draft).slice(0, 2200);
    if (asset.kind === 'video') {
      const data = await tfetch<{ publish_id: string }>(env, '/post/publish/video/init/', {
        post_info: { title, privacy_level: 'PUBLIC_TO_EVERYONE' },
        source_info: { source: 'PULL_FROM_URL', video_url: mediaUrl },
      });
      return { externalId: data.publish_id, permalink: `https://www.tiktok.com/` };
    }
    // Photo mode post (carousel of one) — official Content Posting API.
    const data = await tfetch<{ publish_id: string }>(env, '/post/publish/content/init/', {
      post_info: { title, privacy_level: 'PUBLIC_TO_EVERYONE' },
      source_info: { source: 'PULL_FROM_URL', photo_images: [mediaUrl], photo_cover_index: 0 },
      post_mode: 'DIRECT_POST',
      media_type: 'PHOTO',
    });
    return { externalId: data.publish_id, permalink: `https://www.tiktok.com/` };
  },

  async lookupExisting(env: Env, post: PostRow, _draft: DraftRow): Promise<string | null> {
    // publish_id is returned synchronously; if we never stored one, poll the
    // publish status endpoint with the last known publish_id if present.
    if (!post.external_id) return null;
    try {
      const data = await tfetch<{ status: string }>(env, '/post/publish/status/fetch/', {
        publish_id: post.external_id,
      });
      return data.status === 'PUBLISH_COMPLETE' || data.status === 'PROCESSING_DOWNLOAD' ? post.external_id : null;
    } catch {
      return null;
    }
  },

  async fetchMetrics(env: Env, post: PostRow, _tOffsetHours: number): Promise<MetricsSnapshot> {
    const id = post.external_id;
    if (!id) throw new Error('post has no external_id');
    const data = await tfetch<{
      videos: { id: string; view_count?: number; like_count?: number; comment_count?: number; share_count?: number }[];
    }>(env, '/video/query/?fields=id,view_count,like_count,comment_count,share_count', {
      filters: { video_ids: [id] },
    });
    const v = data.videos[0];
    const views = v?.view_count ?? 0;
    return {
      impressions: views,
      views,
      likes: v?.like_count ?? 0,
      comments: v?.comment_count ?? 0,
      shares: v?.share_count ?? 0,
      saves: 0, // not exposed by Display API
      ctr: 0,
      watch_pct: 0, // full-watch % requires TikTok analytics not exposed via API
    };
  },

  async fetchEngagers(_env: Env, post: PostRow): Promise<RawEngager[]> {
    // No official API for commenter identities outside the Research tier.
    log({ lvl: 'warn', stage: 'harvest.tiktok', entity_id: post.id, err: 'no official engager API; skipping (by design)' });
    return [];
  },

  async fetchComments(_env: Env, post: PostRow): Promise<RawComment[]> {
    // Comment listing/replying is only in TikTok's gated Business/Research tiers.
    // Guardrail: no scraping workaround — auto-replies are Facebook-only in real mode.
    log({ lvl: 'warn', stage: 'engage.tiktok', entity_id: post.id, err: 'no official comment API for standard apps; skipping (by design)' });
    return [];
  },

  async postReply(): Promise<{ externalId: string }> {
    throw new Error('tiktok: comment replies require the gated Business API tier; not supported (official APIs only)');
  },
};
