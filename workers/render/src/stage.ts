import { addSpend, budgetOk } from '../../../shared/budget';
import { log } from '../../../shared/log';
import { isPaused } from '../../../shared/ops';
import { detId } from '../../../shared/util';
import type { DraftRow, Env } from '../../../shared/types';

/**
 * render: template-driven deterministic media composition (zero marginal cost)
 * in preference to generative video — cost per asset is logged either way.
 *
 * ASSUMPTION: v1 ships text-card images for both platforms. TikTok is posted
 * in official PHOTO mode (carousel of one), Facebook as a photo post. True
 * video assembly is a pluggable follow-up (external render API — flagged as a
 * cost item in the PR notes); the assets table already supports kind='video'.
 */

const SIZES = {
  facebook: { width: 1080, height: 1350 },
  tiktok: { width: 1080, height: 1920 },
} as const;

const TEMPLATE_COST_USD = 0; // deterministic composition, no external calls

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function wrap(text: string, maxChars: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    if ((cur + ' ' + w).trim().length > maxChars) {
      if (cur) lines.push(cur.trim());
      cur = w;
    } else {
      cur = `${cur} ${w}`;
    }
  }
  if (cur.trim()) lines.push(cur.trim());
  return lines.slice(0, 8);
}

export function composeCard(draft: DraftRow): { svg: string; width: number; height: number } {
  const { width, height } = SIZES[draft.platform];
  const hookLines = wrap(draft.hook, 20);
  const ctaLines = wrap(draft.cta, 34);
  const hookSize = 72;
  const startY = height / 2 - (hookLines.length * hookSize) / 2;
  const hookTspans = hookLines
    .map((l, i) => `<tspan x="${width / 2}" y="${startY + i * (hookSize + 12)}">${esc(l)}</tspan>`)
    .join('');
  const ctaTspans = ctaLines
    .map((l, i) => `<tspan x="${width / 2}" y="${height - 180 + i * 44}">${esc(l)}</tspan>`)
    .join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0%" stop-color="#0f172a"/><stop offset="100%" stop-color="#1e3a5f"/>
  </linearGradient></defs>
  <rect width="${width}" height="${height}" fill="url(#bg)"/>
  <rect x="48" y="48" width="${width - 96}" height="${height - 96}" fill="none" stroke="#38bdf8" stroke-width="3" rx="24"/>
  <text font-family="Arial, Helvetica, sans-serif" font-size="${hookSize}" font-weight="800" fill="#f8fafc" text-anchor="middle">${hookTspans}</text>
  <text font-family="Arial, Helvetica, sans-serif" font-size="36" fill="#7dd3fc" text-anchor="middle">${ctaTspans}</text>
</svg>`;
  return { svg, width, height };
}

export type RenderOutcome = 'done' | 'budget_stop' | 'missing_draft' | 'paused';

export async function renderDraft(env: Env, draftId: string): Promise<RenderOutcome> {
  if (await isPaused(env)) return 'paused';
  if (!(await budgetOk(env, 'render'))) return 'budget_stop';

  const draft = await env.DB.prepare('SELECT * FROM drafts WHERE id = ?').bind(draftId).first<DraftRow>();
  if (!draft) {
    log({ lvl: 'warn', stage: 'render', entity_id: draftId, err: 'draft not found' });
    return 'missing_draft';
  }

  const { svg, width, height } = composeCard(draft);
  const r2Key = `assets/${draft.id}/card.svg`;
  // R2 put is idempotent by key — replays overwrite with identical bytes.
  await env.MEDIA.put(r2Key, svg, { httpMetadata: { contentType: 'image/svg+xml' } });

  const assetId = await detId('a', `${draft.id}:image`);
  await env.DB.prepare(
    'INSERT OR IGNORE INTO assets (id, draft_id, kind, r2_key, duration_ms, width, height) VALUES (?,?,?,?,?,?,?)'
  )
    .bind(assetId, draft.id, 'image', r2Key, null, width, height)
    .run();

  await addSpend(env, TEMPLATE_COST_USD, 'render');
  log({ lvl: 'info', stage: 'render.done', entity_id: draft.id, r2_key: r2Key, cost_usd: TEMPLATE_COST_USD });

  await env.Q_SCHEDULE.send({ draftId: draft.id });
  return 'done';
}
