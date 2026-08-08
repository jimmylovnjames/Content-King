import { alert } from './alert';
import { log } from './log';
import { utcDay } from './util';
import type { Env } from './types';

/**
 * KV-backed daily spend counter covering LLM + media + enrichment calls.
 * Pipeline hard-stops (spending stages refuse to run) at 80% of DAILY_BUDGET_USD.
 *
 * ASSUMPTION: KV read-modify-write is not atomic; concurrent stages can
 * under-count briefly. Acceptable for a spend *guardrail* (cron cadence is
 * minutes, drift is cents); an exact ledger would use a DO. The 80% trip point
 * (not 100%) also absorbs this slack.
 */

const STOP_FRACTION = 0.8;

export function dailyBudgetUsd(env: Env): number {
  const n = Number(env.DAILY_BUDGET_USD ?? '10');
  return Number.isFinite(n) && n > 0 ? n : 10;
}

export async function spendToday(env: Env, now = Date.now()): Promise<number> {
  const raw = await env.CONFIG.get(`spend:${utcDay(now)}`);
  return raw ? Number(raw) : 0;
}

/** Returns true if spending stages are allowed to proceed. Notifies once per day on trip. */
export async function budgetOk(env: Env, stage: string, now = Date.now()): Promise<boolean> {
  const spent = await spendToday(env, now);
  const limit = dailyBudgetUsd(env) * STOP_FRACTION;
  if (spent < limit) return true;
  const day = utcDay(now);
  const alerted = await env.CONFIG.get(`spend_alerted:${day}`);
  if (!alerted) {
    await env.CONFIG.put(`spend_alerted:${day}`, '1', { expirationTtl: 86400 * 3 });
    await alert(
      env,
      'content-engine: budget hard stop',
      `Daily spend $${spent.toFixed(2)} reached 80% of $${dailyBudgetUsd(env).toFixed(2)}. Pipeline paused until tomorrow (UTC).`,
      { priority: 'high', fields: { spent: `$${spent.toFixed(2)}`, budget: `$${dailyBudgetUsd(env).toFixed(2)}` } }
    );
  }
  log({ lvl: 'warn', stage, err: 'budget_stop', spent, limit });
  return false;
}

export async function addSpend(env: Env, usd: number, category: string, now = Date.now()): Promise<void> {
  if (usd <= 0) return;
  const key = `spend:${utcDay(now)}`;
  const cur = await env.CONFIG.get(key);
  const next = (cur ? Number(cur) : 0) + usd;
  await env.CONFIG.put(key, String(next), { expirationTtl: 86400 * 7 });
  log({ lvl: 'info', stage: 'spend', entity_id: category, usd, total_today: next });
}
