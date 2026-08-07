import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import type { SlotResult } from '../workers/dispatch/src/governor';
import type { RateConfig } from '../shared/kvconfig';

const T = Date.UTC(2026, 0, 10, 9, 0, 0);

async function acquire(name: string, config: RateConfig, now: number): Promise<SlotResult> {
  const stub = env.RATE_GOVERNOR.get(env.RATE_GOVERNOR.idFromName(name));
  const res = await stub.fetch('https://do/acquire', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ config, now }),
  });
  return (await res.json()) as SlotResult;
}

async function report(name: string, grantId: string, ok: boolean, now: number): Promise<void> {
  const stub = env.RATE_GOVERNOR.get(env.RATE_GOVERNOR.idFromName(name));
  await stub.fetch('https://do/report', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ grantId, ok, now }),
  });
}

describe('RateGovernorDO', () => {
  it('denies over-budget requests (per-hour) with a retry-after', async () => {
    const cfg: RateConfig = { perHour: 2, perDay: 10, minSpacingMs: 0, jitterMs: 0 };
    const g1 = await acquire('facebook:main', cfg, T);
    const g2 = await acquire('facebook:main', cfg, T + 1000);
    expect(g1.granted).toBe(true);
    expect(g2.granted).toBe(true);

    const denied = await acquire('facebook:main', cfg, T + 2000);
    expect(denied.granted).toBe(false);
    if (!denied.granted) {
      expect(denied.reason).toBe('per_hour');
      expect(denied.retryAfterMs).toBeGreaterThan(0);
      expect(denied.retryAfterMs).toBeLessThanOrEqual(3_600_000);
    }
  });

  it('denies over-budget requests (per-day) even across hour boundaries', async () => {
    const cfg: RateConfig = { perHour: 2, perDay: 3, minSpacingMs: 0, jitterMs: 0 };
    expect((await acquire('tiktok:main', cfg, T)).granted).toBe(true);
    expect((await acquire('tiktok:main', cfg, T + 1000)).granted).toBe(true);
    // next hour: hourly budget resets, third grant of the day succeeds
    expect((await acquire('tiktok:main', cfg, T + 3_600_000)).granted).toBe(true);
    // day budget (3) exhausted
    const denied = await acquire('tiktok:main', cfg, T + 2 * 3_600_000);
    expect(denied.granted).toBe(false);
    if (!denied.granted) expect(denied.reason).toBe('per_day');
  });

  it('enforces minimum spacing between grants', async () => {
    const cfg: RateConfig = { perHour: 10, perDay: 10, minSpacingMs: 20 * 60_000, jitterMs: 0 };
    expect((await acquire('facebook:spacing', cfg, T)).granted).toBe(true);
    const denied = await acquire('facebook:spacing', cfg, T + 60_000);
    expect(denied.granted).toBe(false);
    if (!denied.granted) {
      expect(denied.reason).toBe('spacing');
      expect(denied.retryAfterMs).toBe(19 * 60_000);
    }
    expect((await acquire('facebook:spacing', cfg, T + 21 * 60_000)).granted).toBe(true);
  });

  it('refunds the budget slot when a post fails', async () => {
    const cfg: RateConfig = { perHour: 1, perDay: 5, minSpacingMs: 0, jitterMs: 0 };
    const g = await acquire('facebook:refund', cfg, T);
    expect(g.granted).toBe(true);
    // budget exhausted while the grant is held
    expect((await acquire('facebook:refund', cfg, T + 1000)).granted).toBe(false);
    // failed publish refunds the slot
    if (g.granted) await report('facebook:refund', g.grantId, false, T + 2000);
    expect((await acquire('facebook:refund', cfg, T + 3000)).granted).toBe(true);
  });
});
