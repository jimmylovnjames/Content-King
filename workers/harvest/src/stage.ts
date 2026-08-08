import { log } from '../../../shared/log';
import { isPaused } from '../../../shared/ops';
import { getAdapter } from '../../../shared/platforms';
import { detId } from '../../../shared/util';
import { enrichCascade, icpScore, ICP_THRESHOLD } from './enrich';
import type { Env, PostRow } from '../../../shared/types';

/**
 * harvest: engagers -> dedupe -> enrich (cost-ordered cascade) -> ICP score.
 * Only leads above threshold enter the outbound queue; everything else stays
 * as a record. Official APIs only — platforms without an engager API yield [].
 */

const LOOKBACK_MS = 7 * 24 * 3_600_000;

export interface HarvestResult {
  engagersSeen: number;
  newLeads: number;
  qualified: number;
}

export async function runHarvest(env: Env, now = Date.now()): Promise<HarvestResult> {
  if (await isPaused(env)) {
    log({ lvl: 'warn', stage: 'harvest.done', err: 'paused', note: 'cfg:paused=on — harvest skipped' });
    return { engagersSeen: 0, newLeads: 0, qualified: 0 };
  }
  const posts = await env.DB.prepare("SELECT * FROM posts WHERE status='posted' AND posted_at >= ?")
    .bind(now - LOOKBACK_MS)
    .all<PostRow>();

  let engagersSeen = 0;
  let newLeads = 0;
  let qualified = 0;

  for (const post of posts.results ?? []) {
    const adapter = getAdapter(env, post.platform);
    let raws;
    try {
      raws = await adapter.fetchEngagers(env, post);
    } catch (e) {
      log({ lvl: 'error', stage: 'harvest.fetch', entity_id: post.id, err: String(e) });
      continue;
    }

    for (const raw of raws) {
      engagersSeen++;
      const engagerId = await detId('e', `${post.platform}:${raw.externalUid}`);
      // Dedupe on UNIQUE(platform, external_uid); repeat sightings bump counters only.
      await env.DB.prepare(
        `INSERT INTO engagers (id, platform, handle, external_uid, first_seen, last_seen, interactions)
         VALUES (?,?,?,?,?,?,1)
         ON CONFLICT(platform, external_uid)
         DO UPDATE SET last_seen = excluded.last_seen, interactions = engagers.interactions + 1, handle = excluded.handle`
      )
        .bind(engagerId, post.platform, raw.handle, raw.externalUid, now, now)
        .run();

      const hasLead = await env.DB.prepare('SELECT 1 AS x FROM leads WHERE engager_id = ?').bind(engagerId).first();
      if (hasLead) continue;

      const enriched = await enrichCascade(env, raw);
      const score = icpScore(enriched, raw.bio);
      const status = score >= ICP_THRESHOLD ? 'qualified' : 'recorded';
      const leadId = await detId('lead', engagerId);
      const res = await env.DB.prepare(
        `INSERT OR IGNORE INTO leads (id, engager_id, name, company, role, domain, email, source, confidence, icp_score, status, enriched_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
      )
        .bind(
          leadId,
          engagerId,
          enriched.name,
          enriched.company,
          enriched.role,
          enriched.domain,
          enriched.email,
          enriched.source,
          enriched.confidence,
          score,
          status,
          now
        )
        .run();
      if (res.meta.changes > 0) {
        newLeads++;
        log({ lvl: 'info', stage: 'harvest.lead', entity_id: leadId, icp_score: score, status, source: enriched.source });
        if (status === 'qualified') {
          qualified++;
          await env.Q_OUTBOUND.send({ leadId });
        }
      }
    }
  }

  log({ lvl: 'info', stage: 'harvest.done', engagersSeen, newLeads, qualified });
  return { engagersSeen, newLeads, qualified };
}

/**
 * /leads/forget — deletion requests (NZ Privacy Act 2020 / GDPR erasure).
 * Deletes the lead AND the underlying engager record.
 */
export interface ForgetRequest {
  platform?: string;
  external_uid?: string;
  handle?: string;
  email?: string;
}

export async function forgetLead(env: Env, req: ForgetRequest): Promise<{ engagers: number; leads: number }> {
  const ids: string[] = [];
  if (req.platform && req.external_uid) {
    const r = await env.DB.prepare('SELECT id FROM engagers WHERE platform = ? AND external_uid = ?')
      .bind(req.platform, req.external_uid)
      .all<{ id: string }>();
    ids.push(...(r.results ?? []).map((x) => x.id));
  }
  if (req.handle) {
    const r = await env.DB.prepare('SELECT id FROM engagers WHERE handle = ?').bind(req.handle).all<{ id: string }>();
    ids.push(...(r.results ?? []).map((x) => x.id));
  }
  if (req.email) {
    const r = await env.DB.prepare('SELECT engager_id AS id FROM leads WHERE email = ?').bind(req.email).all<{ id: string }>();
    ids.push(...(r.results ?? []).map((x) => x.id));
  }
  const unique = [...new Set(ids)];
  let leads = 0;
  let engagers = 0;
  for (const id of unique) {
    leads += (await env.DB.prepare('DELETE FROM leads WHERE engager_id = ?').bind(id).run()).meta.changes;
    engagers += (await env.DB.prepare('DELETE FROM engagers WHERE id = ?').bind(id).run()).meta.changes;
  }
  log({ lvl: 'info', stage: 'harvest.forget', engagers, leads });
  return { engagers, leads };
}
