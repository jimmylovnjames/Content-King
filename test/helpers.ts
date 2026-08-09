import { env as testEnv } from 'cloudflare:test';
import type { Env, IdeateMsg, OutboundMsg, RenderMsg, ScheduleMsg } from '../shared/types';

/**
 * Queue capture stub: satisfies the Queue interface structurally so stage
 * functions run unmodified while tests inspect + manually redrive messages
 * (Cloudflare Queues delivery isn't simulated in the vitest pool).
 */
const fakeMetrics = { backlogCount: 0, backlogBytes: 0 };

export class FakeQueue<Body> implements Queue<Body> {
  msgs: Body[] = [];
  async metrics(): Promise<QueueMetrics> {
    return fakeMetrics as QueueMetrics;
  }
  async send(message: Body, _options?: QueueSendOptions): Promise<QueueSendResponse> {
    this.msgs.push(message);
    return { metadata: { metrics: fakeMetrics } };
  }
  async sendBatch(messages: Iterable<MessageSendRequest<Body>>, _options?: QueueSendBatchOptions): Promise<QueueSendBatchResponse> {
    for (const m of messages) this.msgs.push(m.body);
    return { metadata: { metrics: fakeMetrics } };
  }
  drain(): Body[] {
    const out = this.msgs;
    this.msgs = [];
    return out;
  }
}

export interface TestCtx {
  env: Env;
  qIdeate: FakeQueue<IdeateMsg>;
  qRender: FakeQueue<RenderMsg>;
  qSchedule: FakeQueue<ScheduleMsg>;
  qOutbound: FakeQueue<OutboundMsg>;
}

export function makeCtx(): TestCtx {
  const qIdeate = new FakeQueue<IdeateMsg>();
  const qRender = new FakeQueue<RenderMsg>();
  const qSchedule = new FakeQueue<ScheduleMsg>();
  const qOutbound = new FakeQueue<OutboundMsg>();
  const env: Env = {
    ...testEnv,
    Q_IDEATE: qIdeate,
    Q_RENDER: qRender,
    Q_SCHEDULE: qSchedule,
    Q_OUTBOUND: qOutbound,
  };
  return { env, qIdeate, qRender, qSchedule, qOutbound };
}

/** Wipe all tables (FK-safe order) so each test starts from a clean slate. */
export async function resetDb(env: Env): Promise<void> {
  const order = ['anomalies', 'replies', 'comments', 'metrics', 'leads', 'engagers', 'experiments', 'posts', 'assets', 'drafts', 'products', 'signals', 'learnings'];
  for (const t of order) await env.DB.prepare(`DELETE FROM ${t}`).run();
  // keep campaign rows; ensure default exists for forge FK
  await env.DB.prepare(
    `INSERT OR IGNORE INTO campaigns (id, name, goal, brief, tone, cta_pref, platforms, post_hours, status, created_at, updated_at)
     VALUES ('camp_jimmy_default','Jimmy James — always on','','','direct','comment_prompt','["facebook"]','[7,12,18,21]','active',0,0)`
  ).run();
}

export async function count(env: Env, table: string): Promise<number> {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS c FROM ${table}`).first<{ c: number }>();
  return row?.c ?? 0;
}

export async function allCounts(env: Env): Promise<Record<string, number>> {
  const tables = ['signals', 'drafts', 'assets', 'posts', 'metrics', 'engagers', 'leads', 'experiments', 'learnings', 'comments', 'replies'];
  const out: Record<string, number> = {};
  for (const t of tables) out[t] = await count(env, t);
  return out;
}

/** Open up the rate governor so throughput tests aren't the bottleneck. */
export async function setGenerousRates(env: Env): Promise<void> {
  const cfg = JSON.stringify({ perHour: 100, perDay: 100, minSpacingMs: 0, jitterMs: 0 });
  await env.CONFIG.put('cfg:rate:facebook', cfg);
  await env.CONFIG.put('cfg:rate:tiktok', cfg);
}

/** API-publish path for tests that assert dispatch/engage automation. */
export async function enableApiPublish(env: Env): Promise<void> {
  await env.CONFIG.put('cfg:copy_paste', 'off');
}

/** Studio copy-paste path (product default). */
export async function enableCopyPaste(env: Env): Promise<void> {
  await env.CONFIG.put('cfg:copy_paste', 'on');
}

export async function setTightRates(env: Env, perHour: number, perDay: number): Promise<void> {
  const cfg = JSON.stringify({ perHour, perDay, minSpacingMs: 0, jitterMs: 0 });
  await env.CONFIG.put('cfg:rate:facebook', cfg);
  await env.CONFIG.put('cfg:rate:tiktok', cfg);
}

// ---- autonomous engagement replies ----

/** Let replies API-send on their own, whatever the publish path is doing. */
export async function enableAutoEngage(env: Env): Promise<void> {
  await env.CONFIG.put('cfg:auto_engage', 'on');
}

export async function clearAutoEngage(env: Env): Promise<void> {
  await env.CONFIG.delete('cfg:auto_engage');
}

// ---- Jimmy James mode helpers ----

export async function enableJimmyMode(env: Env): Promise<void> {
  await env.CONFIG.put('cfg:jimmy_james', 'on');
}

export async function clearJimmyMode(env: Env): Promise<void> {
  for (const k of ['cfg:jimmy_james', 'cfg:product_pitch', 'cfg:product_ratio']) await env.CONFIG.delete(k);
}

export async function addProduct(
  env: Env,
  p: { id: string; name: string; tagline?: string; description?: string; url?: string; price?: string; priority?: number; status?: string }
): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO products (id, name, tagline, description, url, price, priority, status, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,0,0)`
  )
    .bind(p.id, p.name, p.tagline ?? '', p.description ?? '', p.url ?? '', p.price ?? '', p.priority ?? 1, p.status ?? 'active')
    .run();
}
