import { seedFromString, seededRng } from '../util';
import type { PlatformAdapter, PublishResult, RawComment, RawEngager } from './adapter';
import type { AssetRow, DraftRow, Env, MetricsSnapshot, Platform, PostRow } from '../types';

/**
 * MOCK=1 adapter: zero external calls, deterministic outputs.
 * Metrics grow with the time offset and vary pseudo-randomly per post so the
 * learning loop produces distinguishable arm means offline.
 */
export function mockAdapter(platform: Platform): PlatformAdapter {
  return {
    platform,

    async publish(_env: Env, post: PostRow, _draft: DraftRow, _asset: AssetRow, _mediaUrl: string): Promise<PublishResult> {
      return {
        externalId: `mock_${platform}_${post.id}`,
        permalink: `https://mock.local/${platform}/${post.id}`,
      };
    },

    async lookupExisting(_env: Env, post: PostRow): Promise<string | null> {
      return `mock_${platform}_${post.id}`;
    },

    async fetchMetrics(_env: Env, post: PostRow, tOffsetHours: number): Promise<MetricsSnapshot> {
      const rng = seededRng(seedFromString(`${post.id}:${tOffsetHours}`));
      const growth = Math.log2(tOffsetHours + 1) + 1; // 1h→2, 6h→3.8, 24h→5.6, 72h→7.2
      const impressions = Math.floor((200 + rng() * 800) * growth);
      const views = platform === 'tiktok' ? Math.floor(impressions * (0.7 + rng() * 0.3)) : Math.floor(impressions * 0.5);
      return {
        impressions,
        views,
        likes: Math.floor(impressions * (0.01 + rng() * 0.04)),
        comments: Math.floor(impressions * rng() * 0.01),
        shares: Math.floor(impressions * rng() * 0.008),
        saves: Math.floor(impressions * rng() * 0.012),
        ctr: Number((rng() * 0.05).toFixed(4)),
        watch_pct: platform === 'tiktok' ? Math.floor(30 + rng() * 60) : 0,
      };
    },

    async fetchEngagers(_env: Env, post: PostRow): Promise<RawEngager[]> {
      const rng = seededRng(seedFromString(`engagers:${post.id}`));
      const pool: RawEngager[] = [
        {
          externalUid: `${platform}_u_1001`,
          handle: 'sam.ops',
          displayName: 'Sam Harper',
          bio: 'Operations Manager at Kowhai Logistics — kowhailogistics.co.nz',
        },
        {
          externalUid: `${platform}_u_1002`,
          handle: 'jules.builds',
          displayName: 'Jules Winter',
          bio: 'Founder @ Fernline Studio | ecommerce',
        },
        {
          externalUid: `${platform}_u_1003`,
          handle: 'randomfan42',
          displayName: 'Alex',
          bio: 'just here for the vibes',
        },
        {
          externalUid: `${platform}_u_1004`,
          handle: 'mkt.magda',
          displayName: 'Magda Reeve',
          bio: 'Marketing Director, Southern Cross Retail Group',
        },
      ];
      // Every post attracts the first ICP-looking engager plus a random slice.
      const extra = pool.slice(1).filter(() => rng() > 0.4);
      return [pool[0]!, ...extra];
    },

    async fetchComments(_env: Env, post: PostRow): Promise<RawComment[]> {
      // Deterministic mix: a question, praise, spam, and one of our own replies.
      return [
        {
          externalCommentId: `${post.id}_c1`,
          authorUid: `${platform}_u_1001`,
          authorHandle: 'sam.ops',
          text: 'Does this work for small pages too?',
          createdAt: post.posted_at,
          isOwn: false,
        },
        {
          externalCommentId: `${post.id}_c2`,
          authorUid: `${platform}_u_1002`,
          authorHandle: 'jules.builds',
          text: 'Love this, super useful!',
          createdAt: post.posted_at,
          isOwn: false,
        },
        {
          externalCommentId: `${post.id}_c3`,
          authorUid: `${platform}_u_9999`,
          authorHandle: 'spamlord',
          text: 'Get 10k free followers, check my profile!! http://sketchy.example',
          createdAt: post.posted_at,
          isOwn: false,
        },
        {
          externalCommentId: `${post.id}_c4`,
          authorUid: `${platform}_page_self`,
          authorHandle: 'our.page',
          text: 'Thanks all!',
          createdAt: post.posted_at,
          isOwn: true,
        },
      ];
    },

    async postReply(_env: Env, _post: PostRow, externalCommentId: string, _text: string): Promise<{ externalId: string }> {
      return { externalId: `mock_reply_${externalCommentId}` };
    },
  };
}
