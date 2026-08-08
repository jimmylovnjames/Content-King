import { log } from './log';
import type { Env } from './types';

/**
 * Global operational kill-switch. Set `cfg:paused = "on"` in KV to immediately
 * stop every spending + publishing stage (forge, render, dispatch, engage,
 * harvest) with no redeploy. Read-only stages (scout, pulse metrics) keep
 * running so the pipeline resumes with fresh state the moment you unpause.
 *
 * This is deliberately separate from the budget guard: budget is an automatic
 * cost ceiling, pause is a manual "stop everything now" lever for incidents
 * (a bad prompt, a platform issue, an account review).
 */
export async function isPaused(env: Env): Promise<boolean> {
  return (await env.CONFIG.get('cfg:paused')) === 'on';
}

/** Convenience guard: logs once and returns false when paused. */
export async function activeOrLog(env: Env, stage: string): Promise<boolean> {
  if (await isPaused(env)) {
    log({ lvl: 'warn', stage, err: 'paused', note: 'cfg:paused=on — stage skipped' });
    return false;
  }
  return true;
}
