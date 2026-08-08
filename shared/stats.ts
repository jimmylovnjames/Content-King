/**
 * Small, dependency-free statistics for the learning loop. Used to decide when
 * one arm is *significantly* better than the field (not just numerically ahead)
 * so the dashboard/API can call a winner instead of chasing noise.
 */

/** Abramowitz & Stegun 7.1.26 error-function approximation (max err ~1.5e-7). */
function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-ax * ax);
  return sign * y;
}

/** Standard normal CDF. */
export function normalCdf(z: number): number {
  return 0.5 * (1 + erf(z / Math.SQRT2));
}

export interface ArmStat {
  dimension: string;
  arm: string;
  n: number;
  mean: number;
  stderr: number;
}

export interface TwoSample {
  z: number;
  /** two-sided p-value */
  p: number;
}

/**
 * Two-sample z-test on two arm means. Treats each arm's stored stderr as the
 * standard error of its mean; the difference's SE is sqrt(seA^2 + seB^2).
 */
export function zTwoSample(a: ArmStat, b: ArmStat): TwoSample {
  const se = Math.sqrt(a.stderr * a.stderr + b.stderr * b.stderr);
  if (!(se > 0)) {
    // No spread to compare against: treat any mean gap as maximal, ties as null.
    const z = a.mean === b.mean ? 0 : a.mean > b.mean ? Infinity : -Infinity;
    return { z, p: a.mean === b.mean ? 1 : 0 };
  }
  const z = (a.mean - b.mean) / se;
  const p = 2 * (1 - normalCdf(Math.abs(z)));
  return { z, p };
}

export interface Winner {
  dimension: string;
  best: ArmStat | null;
  runnerUp: ArmStat | null;
  /** best is significantly ahead of the runner-up (p < alpha and enough data) */
  significant: boolean;
  p: number | null;
}

/**
 * Pick the leading arm of a dimension and decide whether its lead is
 * statistically credible. Requires the winner to have at least `minN`
 * observations and to beat the runner-up at the given significance level.
 */
export function pickWinner(dimension: string, arms: ArmStat[], minN = 5, alpha = 0.05): Winner {
  const ranked = [...arms].filter((a) => a.n > 0).sort((x, y) => y.mean - x.mean);
  const best = ranked[0] ?? null;
  const runnerUp = ranked[1] ?? null;
  if (!best || !runnerUp) {
    return { dimension, best, runnerUp, significant: false, p: null };
  }
  const { p } = zTwoSample(best, runnerUp);
  const significant = best.n >= minN && p < alpha && best.mean > runnerUp.mean;
  return { dimension, best, runnerUp, significant, p };
}
