import icp from '../../../config/icp.json';
import { addSpend, budgetOk } from '../../../shared/budget';
import { log } from '../../../shared/log';
import { isMock, type Env } from '../../../shared/types';
import type { RawEngager } from '../../../shared/platforms';

/**
 * Cost-ordered enrichment cascade: free/public signals first, paid API last,
 * stopping as soon as confidence > 0.8. Every field records its `source`
 * (provenance) — required for NZ Privacy Act 2020 / GDPR accountability.
 * Only business-context data from public/consented sources is stored.
 */

export interface Enriched {
  name: string | null;
  company: string | null;
  role: string | null;
  domain: string | null;
  email: string | null;
  source: string;
  confidence: number;
}

const CONFIDENCE_STOP = 0.8;
const PAID_CALL_COST_USD = 0.1;

const ROLE_RE = new RegExp(`\\b(${(icp.role_keywords as string[]).join('|').replace(/ /g, '\\s')})\\b`, 'i');
const COMPANY_RE = /(?:at|@)\s+([A-Z][\w&'-]*(?:\s+[A-Z][\w&'-]*){0,3})/;
const DOMAIN_RE = /\b([a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|co\.nz|nz|com\.au|io|co|org|net))\b/i;

/** Step 1 — free: parse the public profile text the engager chose to publish. */
function fromPublicProfile(e: RawEngager): Enriched {
  const text = `${e.displayName ?? ''} | ${e.bio ?? ''}`;
  const role = ROLE_RE.exec(e.bio ?? '')?.[0] ?? null;
  const company = COMPANY_RE.exec(e.bio ?? '')?.[1]?.trim() ?? null;
  const domain = DOMAIN_RE.exec(text)?.[1]?.toLowerCase() ?? null;
  let confidence = 0.1;
  if (e.displayName) confidence += 0.1;
  if (role) confidence += 0.3;
  if (company) confidence += 0.25;
  if (domain) confidence += 0.2;
  return {
    name: e.displayName ?? null,
    company,
    role,
    domain,
    email: null,
    source: 'public_profile',
    confidence: Number(confidence.toFixed(2)),
  };
}

/** Step 2 — free: confirm a claimed domain resolves (public web, no auth). */
async function confirmDomain(env: Env, cur: Enriched): Promise<Enriched> {
  if (!cur.domain) return cur;
  if (isMock(env)) return { ...cur, confidence: Math.min(1, cur.confidence + 0.15), source: `${cur.source}+domain_check` };
  try {
    const res = await fetch(`https://${cur.domain}`, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(4000) });
    if (res.ok) return { ...cur, confidence: Math.min(1, cur.confidence + 0.15), source: `${cur.source}+domain_check` };
  } catch {
    /* unresolvable domain: keep confidence as-is */
  }
  return cur;
}

/**
 * Step 3 — paid, last resort. Stubbed integration point for a B2B enrichment
 * API (person match by name+company). Only business emails from the vendor's
 * consented dataset; never personal emails from non-public sources.
 */
async function paidEnrich(env: Env, e: RawEngager, cur: Enriched): Promise<Enriched> {
  if (isMock(env)) {
    if (!cur.role || !cur.company) return cur;
    await addSpend(env, PAID_CALL_COST_USD, 'enrichment');
    const dom = cur.domain ?? `${cur.company.toLowerCase().replace(/[^a-z0-9]/g, '')}.example`;
    return {
      ...cur,
      email: `${(cur.name ?? e.handle).toLowerCase().split(/\s+/)[0]}@${dom}`,
      domain: dom,
      source: `${cur.source}+paid_api(mock)`,
      confidence: 0.9,
    };
  }
  if (!env.ENRICH_API_KEY) {
    log({ lvl: 'debug', stage: 'harvest.enrich', err: 'ENRICH_API_KEY unset — skipping paid tier' });
    return cur;
  }
  if (!(await budgetOk(env, 'harvest.enrich'))) return cur;
  await addSpend(env, PAID_CALL_COST_USD, 'enrichment');
  // ASSUMPTION: wire your vendor of choice here (Apollo/Clearbit-style match).
  // Deliberately not implemented against a specific vendor until one is chosen.
  log({ lvl: 'warn', stage: 'harvest.enrich', err: 'paid tier configured but no vendor integration selected; see RUNBOOK' });
  return cur;
}

export async function enrichCascade(env: Env, e: RawEngager): Promise<Enriched> {
  let cur = fromPublicProfile(e);
  if (cur.confidence > CONFIDENCE_STOP) return cur;
  cur = await confirmDomain(env, cur);
  if (cur.confidence > CONFIDENCE_STOP) return cur;
  return paidEnrich(env, e, cur);
}

// ---------- ICP scoring ----------

export function icpScore(enriched: Enriched, bio: string | undefined): number {
  const hay = `${enriched.role ?? ''} ${enriched.company ?? ''} ${enriched.domain ?? ''} ${bio ?? ''}`.toLowerCase();
  for (const d of icp.disqualifiers as string[]) {
    if (hay.includes(d)) return 0;
  }
  const w = icp.weights as { role: number; company: number; industry: number; region: number };
  let score = 0;
  if (enriched.role) score += w.role;
  if (enriched.company) score += w.company;
  if ((icp.industry_keywords as string[]).some((k) => hay.includes(k))) score += w.industry;
  if ((icp.region_keywords as string[]).some((k) => hay.includes(k))) score += w.region;
  return Number(score.toFixed(2));
}

export const ICP_THRESHOLD: number = icp.threshold;
