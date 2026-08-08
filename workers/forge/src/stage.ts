import { DIMENSION_NAMES, DIMENSIONS, loadBeliefs, postingHourFromArm, thompsonPick, type Dimension } from '../../../shared/bandit';
import { budgetOk } from '../../../shared/budget';
import { getProductRatio, isProductPitchOn } from '../../../shared/kvconfig';
import { generateCopy, PROMPT_VER, type ProductPitch } from '../../../shared/llm';
import { log } from '../../../shared/log';
import { isPaused } from '../../../shared/ops';
import { activeProducts, pickProduct, productUtmLink, shouldPitchProduct } from '../../../shared/products';
import { detId, seedFromString, seededRng } from '../../../shared/util';
import { platformsFor, type CampaignRow, type Env, type Platform, type ProductRow, type SignalRow } from '../../../shared/types';

const DEFAULT_CAMPAIGN = 'camp_jimmy_default';

async function activeCampaign(env: Env): Promise<CampaignRow | null> {
  return (
    (await env.DB.prepare("SELECT * FROM campaigns WHERE status='active' ORDER BY updated_at DESC LIMIT 1").first<CampaignRow>()) ??
    (await env.DB.prepare('SELECT * FROM campaigns WHERE id = ?').bind(DEFAULT_CAMPAIGN).first<CampaignRow>())
  );
}

/**
 * Jimmy James mode / cfg:product_pitch: deterministically decide whether this
 * signal's variant group markets a product, and which one. Same signal always
 * yields the same decision, so queue replays stay idempotent.
 */
async function productForSignal(env: Env, seed: number): Promise<ProductRow | null> {
  if (!(await isProductPitchOn(env))) return null;
  const products = await activeProducts(env);
  if (!products.length) return null;
  if (!shouldPitchProduct(seed, await getProductRatio(env))) return null;
  return pickProduct(products, seed);
}

function toPitch(product: ProductRow, platform: Platform, campaignId: string, draftId: string): ProductPitch {
  return {
    name: product.name,
    tagline: product.tagline,
    description: product.description,
    price: product.price,
    link: productUtmLink(product, { platform, campaignId, content: draftId }),
  };
}

/**
 * forge: signal -> 4 variants that differ along exactly ONE declared dimension.
 * The varied dimension's 4 arms map 1:1 to the 4 variants; every other
 * dimension is locked to a Thompson-sampled arm (20% exploration floor).
 * Each (dimension, arm, draft) is recorded in `experiments`.
 */

export const N_VARIANTS = 4;

export type ForgeOutcome = 'done' | 'budget_stop' | 'missing_signal' | 'paused';

export async function forgeSignal(env: Env, signalId: string, now = Date.now()): Promise<ForgeOutcome> {
  if (await isPaused(env)) return 'paused';
  if (!(await budgetOk(env, 'forge'))) return 'budget_stop';

  const signal = await env.DB.prepare('SELECT * FROM signals WHERE id = ?').bind(signalId).first<SignalRow>();
  if (!signal) {
    log({ lvl: 'warn', stage: 'forge', entity_id: signalId, err: 'signal not found' });
    return 'missing_signal';
  }

  const campaign = await activeCampaign(env);
  const campaignId = campaign?.id ?? DEFAULT_CAMPAIGN;
  // Campaign can pin CTA preference into locked arms.
  if (campaign?.cta_pref) {
    /* applied below after thompson locks */
  }

  const platforms = platformsFor(env);
  const seed = seedFromString(signal.id);
  const platform = platforms[seed % platforms.length]!;

  // Deterministic per-signal dimension rotation keeps replays idempotent.
  const dimension: Dimension = DIMENSION_NAMES[seed % DIMENSION_NAMES.length]!;
  const arms = DIMENSIONS[dimension];

  const beliefs = await loadBeliefs(env);
  const rng = seededRng(seed);
  const lockedArms: Record<string, string> = {};
  for (const d of DIMENSION_NAMES) {
    if (d !== dimension) lockedArms[d] = thompsonPick(d, beliefs, rng);
  }
  if (campaign?.cta_pref && dimension !== 'cta') lockedArms['cta'] = campaign.cta_pref;

  const product = await productForSignal(env, seed);
  const variantGroup = await detId('vg', signal.id);
  let created = 0;

  for (let i = 0; i < N_VARIANTS; i++) {
    const arm = arms[i]!;
    const draftId = await detId('d', `${signal.id}:${i}`);
    const copy = await generateCopy(env, {
      platform,
      topic: signal.topic,
      title: `${signal.title}${campaign?.brief ? `\nCampaign brief: ${campaign.brief}` : ''}`,
      dimension,
      arm,
      lockedArms,
      ...(product ? { product: toPitch(product, platform, campaignId, draftId) } : {}),
    });
    const hourArm = dimension === 'posting_hour' ? arm : (lockedArms['posting_hour'] ?? 'h12');
    const postHour = postingHourFromArm(hourArm);

    const res = await env.DB.prepare(
      `INSERT OR IGNORE INTO drafts
         (id, signal_id, platform, angle, hook, body, cta, variant_group, variant_no, dimension, arm, post_hour, model, prompt_ver, created_at, campaign_id, product_id)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    )
      .bind(
        draftId,
        signal.id,
        platform,
        `${dimension}=${arm}`,
        copy.hook,
        copy.body,
        copy.cta,
        variantGroup,
        i,
        dimension,
        arm,
        postHour,
        copy.model,
        PROMPT_VER,
        now,
        campaignId,
        product?.id ?? null
      )
      .run();
    if (res.meta.changes > 0) created++;

    await env.DB.prepare(
      'INSERT OR IGNORE INTO experiments (id, dimension, arm, draft_id, created_at) VALUES (?,?,?,?,?)'
    )
      .bind(await detId('x', draftId), dimension, arm, draftId, now)
      .run();

    // At-least-once handoff: downstream is idempotent, so always (re)send.
    await env.Q_RENDER.send({ draftId });
  }

  log({ lvl: 'info', stage: 'forge.done', entity_id: signalId, platform, dimension, created, product: product?.id ?? null });
  return 'done';
}
