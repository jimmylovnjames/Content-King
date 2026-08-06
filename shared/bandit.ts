import { gaussian } from './util';
import type { Env } from './types';

/**
 * Experiment dimensions and their arms. forge varies exactly ONE dimension per
 * variant group (4 variants = the 4 arms of that dimension) and locks the other
 * dimensions to a Thompson-sampled arm, with exploration hard-floored at 20%
 * so the loop cannot collapse onto a local maximum.
 */
export const DIMENSIONS = {
  hook_style: ['question', 'bold_claim', 'stat', 'story'],
  format: ['listicle', 'pov', 'tutorial', 'hot_take'],
  cta: ['comment_prompt', 'follow', 'share', 'save'],
  posting_hour: ['h07', 'h12', 'h18', 'h21'],
} as const;

export type Dimension = keyof typeof DIMENSIONS;
export const DIMENSION_NAMES = Object.keys(DIMENSIONS) as Dimension[];

export const EXPLORATION_FLOOR = 0.2; // non-negotiable per spec

export interface ArmBelief {
  dimension: string;
  arm: string;
  n: number;
  mean: number;
  stderr: number;
}

/** Optimistic prior for unseen arms so they get tried early. */
const PRIOR = { mean: 0.5, stderr: 0.5 };

/**
 * Thompson sampling over the arms of one dimension with a 20% uniform
 * exploration floor. `rng` is injected for deterministic tests.
 */
export function thompsonPick(dimension: Dimension, beliefs: ArmBelief[], rng: () => number): string {
  const arms = DIMENSIONS[dimension];
  if (rng() < EXPLORATION_FLOOR) {
    return arms[Math.floor(rng() * arms.length)] ?? arms[0]!;
  }
  let best: string = arms[0]!;
  let bestSample = -Infinity;
  for (const arm of arms) {
    const b = beliefs.find((x) => x.dimension === dimension && x.arm === arm);
    const mean = b && b.n > 0 ? b.mean : PRIOR.mean;
    const stderr = b && b.n > 0 ? Math.max(b.stderr, 0.01) : PRIOR.stderr;
    const sample = gaussian(rng, mean, stderr);
    if (sample > bestSample) {
      bestSample = sample;
      best = arm;
    }
  }
  return best;
}

export async function loadBeliefs(env: Env): Promise<ArmBelief[]> {
  const rs = await env.DB.prepare('SELECT dimension, arm, n, mean, stderr FROM learnings').all<ArmBelief>();
  return rs.results ?? [];
}

export function postingHourFromArm(arm: string): number {
  const m = /^h(\d{2})$/.exec(arm);
  return m ? Number(m[1]) : 12;
}
