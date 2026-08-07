import { DurableObject } from 'cloudflare:workers';
import { log } from '../../../shared/log';
import { utcDay } from '../../../shared/util';
import type { RateConfig } from '../../../shared/kvconfig';

/**
 * RateGovernorDO — one instance per `platform:account` (idFromName).
 * Owns the posting budget: per-hour, per-day, minimum spacing with jitter.
 * dispatch MUST acquire a slot before every post and report the outcome back.
 * Nothing bypasses this object; it is the single choke point for rate limits.
 *
 * POST /acquire {config, now?} -> {granted:true, grantId} | {granted:false, retryAfterMs, reason}
 * POST /report  {grantId, ok, now?} -> {ok:true}   (failed posts refund the budget slot)
 */

interface AcquireBody {
  config: RateConfig;
  now?: number;
}
interface ReportBody {
  grantId: string;
  ok: boolean;
  now?: number;
}

export class RateGovernorDO extends DurableObject {
  override async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (req.method !== 'POST') return new Response('method not allowed', { status: 405 });
    if (url.pathname === '/acquire') return this.acquire((await req.json()) as AcquireBody);
    if (url.pathname === '/report') return this.report((await req.json()) as ReportBody);
    return new Response('not found', { status: 404 });
  }

  private async acquire(body: AcquireBody): Promise<Response> {
    const now = body.now ?? Date.now();
    const cfg = body.config;
    const hourKey = `hour:${Math.floor(now / 3_600_000)}`;
    const dayKey = `day:${utcDay(now)}`;

    const hourCount = (await this.ctx.storage.get<number>(hourKey)) ?? 0;
    const dayCount = (await this.ctx.storage.get<number>(dayKey)) ?? 0;
    const lastGrantAt = (await this.ctx.storage.get<number>('lastGrantAt')) ?? 0;

    if (dayCount >= cfg.perDay) {
      const midnight = new Date(now);
      midnight.setUTCHours(24, 0, 0, 0);
      return Response.json({ granted: false, reason: 'per_day', retryAfterMs: midnight.getTime() - now });
    }
    if (hourCount >= cfg.perHour) {
      const nextHour = (Math.floor(now / 3_600_000) + 1) * 3_600_000;
      return Response.json({ granted: false, reason: 'per_hour', retryAfterMs: nextHour - now });
    }
    const jitter = Math.floor(Math.random() * cfg.jitterMs); // spacing jitter, not security
    const earliest = lastGrantAt + cfg.minSpacingMs + jitter;
    if (now < earliest) {
      return Response.json({ granted: false, reason: 'spacing', retryAfterMs: earliest - now });
    }

    // Reserve the slot up-front; a failed post refunds via /report.
    const grantId = crypto.randomUUID();
    await this.ctx.storage.put({
      [hourKey]: hourCount + 1,
      [dayKey]: dayCount + 1,
      lastGrantAt: now,
      [`grant:${grantId}`]: { hourKey, dayKey, ts: now },
    });
    await this.prune(now);
    log({ lvl: 'info', stage: 'governor.grant', entity_id: grantId, hour: hourCount + 1, day: dayCount + 1 });
    return Response.json({ granted: true, grantId });
  }

  private async report(body: ReportBody): Promise<Response> {
    const grant = await this.ctx.storage.get<{ hourKey: string; dayKey: string }>(`grant:${body.grantId}`);
    if (!grant) return Response.json({ ok: true, note: 'unknown or already-settled grant' });
    if (!body.ok) {
      // refund the budget slot — a failed publish should not consume quota
      const hour = (await this.ctx.storage.get<number>(grant.hourKey)) ?? 1;
      const day = (await this.ctx.storage.get<number>(grant.dayKey)) ?? 1;
      await this.ctx.storage.put({ [grant.hourKey]: Math.max(0, hour - 1), [grant.dayKey]: Math.max(0, day - 1) });
    }
    await this.ctx.storage.delete(`grant:${body.grantId}`);
    return Response.json({ ok: true });
  }

  /** Drop counter keys older than ~2 days so storage stays tiny. */
  private async prune(now: number): Promise<void> {
    const hourFloor = Math.floor(now / 3_600_000) - 48;
    const all = await this.ctx.storage.list({ prefix: 'hour:' });
    const stale: string[] = [];
    for (const key of all.keys()) {
      const bucket = Number(key.slice(5));
      if (bucket < hourFloor) stale.push(key);
    }
    if (stale.length) await this.ctx.storage.delete(stale);
  }
}

export interface SlotDenied {
  granted: false;
  reason: string;
  retryAfterMs: number;
}
export interface SlotGranted {
  granted: true;
  grantId: string;
}
export type SlotResult = SlotGranted | SlotDenied;
