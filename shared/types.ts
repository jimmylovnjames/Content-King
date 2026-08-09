/**
 * Shared binding surface for all six workers.
 *
 * ASSUMPTION: one superset Env is used across the monorepo instead of per-worker
 * generated types. Each worker's wrangler.jsonc binds only the subset it needs;
 * code paths only touch bindings that exist for that worker. This keeps shared
 * stage functions (which the tests drive directly) typed against one interface.
 */
export interface Env {
  DB: D1Database;
  CONFIG: KVNamespace;
  MEDIA: R2Bucket;
  Q_IDEATE: Queue<IdeateMsg>;
  Q_RENDER: Queue<RenderMsg>;
  Q_SCHEDULE: Queue<ScheduleMsg>;
  Q_OUTBOUND: Queue<OutboundMsg>;
  RATE_GOVERNOR: DurableObjectNamespace;

  // vars
  MOCK?: string;
  VERSION?: string;
  DAILY_BUDGET_USD?: string;
  PLATFORMS?: string; // comma separated, e.g. "facebook,tiktok"
  LLM_MODEL?: string;
  MEDIA_PUBLIC_BASE?: string; // public base URL of the R2 bucket (custom domain)

  // secrets (see SECRETS.md)
  OPENAI_API_KEY?: string;
  FB_PAGE_ID?: string;
  FB_PAGE_ACCESS_TOKEN?: string;
  TIKTOK_ACCESS_TOKEN?: string;
  NTFY_TOPIC?: string;
  REVIEW_TOKEN?: string;
  ENRICH_API_KEY?: string;
  OUTBOUND_WEBHOOK_URL?: string;
  STUDIO_TOKEN?: string; // auth for studio write APIs + local LLM sync
  /** When "1" (default), never API-publish — Jimmy copy-pastes from the studio. */
  COPY_PASTE_MODE?: string;
  /**
   * When "1", Jimmy James mode is on by default: the engine posts to Jimmy's
   * Facebook page as him via the API, auto-sends replies, and actively markets
   * the product catalogue. KV cfg:jimmy_james overrides this var either way.
   */
  JIMMY_JAMES_MODE?: string;
  /**
   * When "1", replies to comments are sent automatically even while posts stay
   * on the copy-paste path. KV cfg:auto_engage overrides this var either way.
   */
  AUTO_ENGAGE?: string;
  ALERT_WEBHOOK_URL?: string; // Slack / Discord / generic webhook for multi-channel alerts
}

// ---- queue message shapes ----
export interface IdeateMsg {
  signalId: string;
}
export interface RenderMsg {
  draftId: string;
}
export interface ScheduleMsg {
  draftId: string;
}
export interface OutboundMsg {
  leadId: string;
}

// ---- rows ----
export interface SignalRow {
  id: string;
  source: string;
  url: string;
  title: string;
  raw: string;
  topic: string;
  velocity: number;
  first_seen: number;
  hash: string;
  origin?: string | null; // null = organic (scout); 'echo:<post_id>' = follow-up of a winning post
}

export interface DraftRow {
  id: string;
  signal_id: string;
  platform: Platform;
  angle: string;
  hook: string;
  body: string;
  cta: string;
  variant_group: string;
  variant_no: number;
  dimension: string;
  arm: string;
  post_hour: number;
  model: string;
  prompt_ver: string;
  created_at: number;
  campaign_id: string | null;
  product_id: string | null;
}

export interface ProductRow {
  id: string;
  name: string;
  tagline: string;
  description: string;
  url: string;
  price: string;
  priority: number;
  status: 'active' | 'archived';
  created_at: number;
  updated_at: number;
}

export interface CampaignRow {
  id: string;
  name: string;
  goal: string;
  brief: string;
  tone: string;
  cta_pref: string;
  platforms: string;
  post_hours: string;
  status: 'active' | 'paused' | 'archived';
  created_at: number;
  updated_at: number;
}

export interface AssetRow {
  id: string;
  draft_id: string;
  kind: 'image' | 'video' | 'thumb';
  r2_key: string;
  duration_ms: number | null;
  width: number;
  height: number;
}

export type PostStatus = 'pending_review' | 'scheduled' | 'posting' | 'posted' | 'failed' | 'rejected';

export interface PostRow {
  id: string;
  draft_id: string;
  platform: Platform;
  account: string;
  external_id: string | null;
  posted_at: number | null;
  permalink: string | null;
  status: PostStatus;
  error: string | null;
  scheduled_at: number;
  attempts: number;
  idempotency_key: string;
  campaign_id: string | null;
  product_id: string | null;
}

export interface MetricsSnapshot {
  impressions: number;
  views: number;
  likes: number;
  comments: number;
  shares: number;
  saves: number;
  ctr: number;
  watch_pct: number;
}

export interface EngagerRow {
  id: string;
  platform: Platform;
  handle: string;
  external_uid: string;
  first_seen: number;
  last_seen: number;
  interactions: number;
}

export interface LeadRow {
  id: string;
  engager_id: string;
  name: string | null;
  company: string | null;
  role: string | null;
  domain: string | null;
  email: string | null;
  source: string;
  confidence: number;
  icp_score: number;
  status: string;
  enriched_at: number;
}

export type CommentClassification = 'question' | 'appreciation' | 'spam' | 'hostile' | 'own';

export interface CommentRow {
  id: string;
  post_id: string;
  platform: Platform;
  external_comment_id: string;
  author_uid: string;
  author_handle: string;
  text: string;
  classification: CommentClassification;
  created_at: number | null;
  fetched_at: number;
}

export type ReplyStatus = 'pending_review' | 'scheduled' | 'posting' | 'posted' | 'failed' | 'rejected';

export interface ReplyRow {
  id: string;
  comment_id: string;
  post_id: string;
  platform: Platform;
  text: string;
  status: ReplyStatus;
  external_id: string | null;
  posted_at: number | null;
  error: string | null;
  attempts: number;
  created_at: number;
}

export type Platform = 'facebook' | 'tiktok';

export const PLATFORM_LIST: Platform[] = ['facebook', 'tiktok'];

export function platformsFor(env: Env): Platform[] {
  const raw = (env.PLATFORMS ?? 'facebook,tiktok').split(',').map((s) => s.trim());
  return PLATFORM_LIST.filter((p) => raw.includes(p));
}

export function isMock(env: Env): boolean {
  return env.MOCK === '1';
}
