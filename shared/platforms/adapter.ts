import type { AssetRow, DraftRow, Env, MetricsSnapshot, Platform, PostRow } from '../types';

export interface PublishResult {
  externalId: string;
  permalink: string;
}

export interface RawEngager {
  externalUid: string;
  handle: string;
  displayName?: string;
  bio?: string;
}

/**
 * Official-API-only surface per platform. No headless browsers, no scraping
 * behind auth, no engagement automation — if the platform has no API for
 * something, the adapter returns empty and we don't do that thing.
 */
export interface PlatformAdapter {
  platform: Platform;
  publish(env: Env, post: PostRow, draft: DraftRow, asset: AssetRow, mediaUrl: string): Promise<PublishResult>;
  /**
   * For failures that may have already succeeded (timeout / 5xx): find the
   * external id of an already-published post before any retry is allowed.
   */
  lookupExisting(env: Env, post: PostRow, draft: DraftRow): Promise<string | null>;
  fetchMetrics(env: Env, post: PostRow, tOffsetHours: number): Promise<MetricsSnapshot>;
  fetchEngagers(env: Env, post: PostRow): Promise<RawEngager[]>;
}

export function caption(draft: DraftRow): string {
  return `${draft.hook}\n\n${draft.body}\n\n${draft.cta}`.trim();
}
