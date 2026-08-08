import type { Env, Platform, ProductRow } from './types';

/**
 * Product catalogue helpers for Jimmy James mode. Forge uses these to decide
 * WHETHER a draft markets a product (deterministic per signal, so replays are
 * idempotent) and WHICH product gets the slot (priority-weighted rotation).
 */

export async function activeProducts(env: Env): Promise<ProductRow[]> {
  const rows = await env.DB.prepare("SELECT * FROM products WHERE status='active' ORDER BY priority DESC, name ASC").all<ProductRow>();
  return rows.results ?? [];
}

/** Deterministic decision: does this seed's draft group pitch a product? */
export function shouldPitchProduct(seed: number, ratio: number): boolean {
  return seed % 100 < Math.round(ratio * 100);
}

/**
 * Priority-weighted deterministic pick: a product with priority 3 gets three
 * rotation slots to a priority-1 product's one. Same seed → same product.
 */
export function pickProduct(products: ProductRow[], seed: number): ProductRow | null {
  if (!products.length) return null;
  const slots: ProductRow[] = [];
  for (const p of products) {
    const weight = Math.max(1, Math.floor(p.priority));
    for (let i = 0; i < weight; i++) slots.push(p);
  }
  return slots[seed % slots.length]!;
}

/**
 * Landing-page link with UTM attribution so Facebook traffic per product per
 * post is measurable in any analytics tool. Existing query strings survive.
 */
export function productUtmLink(
  product: Pick<ProductRow, 'url'>,
  opts: { platform: Platform; campaignId?: string | null; content?: string }
): string {
  if (!product.url) return '';
  const sep = product.url.includes('?') ? '&' : '?';
  const params = new URLSearchParams({
    utm_source: opts.platform,
    utm_medium: 'jimmy_james',
    utm_campaign: opts.campaignId ?? 'jimmy_james',
  });
  if (opts.content) params.set('utm_content', opts.content);
  return `${product.url}${sep}${params.toString()}`;
}
