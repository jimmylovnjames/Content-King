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

export interface RawComment {
  externalCommentId: string;
  authorUid: string;
  authorHandle: string;
  text: string;
  createdAt: number | null;
  /** true when the comment was left by our own page/account */
  isOwn: boolean;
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
  /** Comments on OUR OWN posts only. Platforms without an official API return []. */
  fetchComments(env: Env, post: PostRow): Promise<RawComment[]>;
  /** Public reply to a comment on our own post. Throws if the platform has no official API. */
  postReply(env: Env, post: PostRow, externalCommentId: string, text: string): Promise<{ externalId: string }>;
}

export function caption(draft: DraftRow): string {
  return `${draft.hook}\n\n${draft.body}\n\n${draft.cta}`.trim();
}
