import { describe, expect, it } from 'vitest';
import { runScout } from '../workers/scout/src/stage';
import { forgeSignal } from '../workers/forge/src/stage';
import { renderDraft } from '../workers/render/src/stage';
import { dispatchDue, schedulePost } from '../workers/dispatch/src/stage';
import { runPulse } from '../workers/pulse/src/stage';
import { runEngage } from '../workers/engage/src/stage';
import { apiProducts } from '../workers/pulse/src/api';
import { createProduct, setMode, updateProduct } from '../workers/studio/src/api';
import { isCopyPasteMode, isJimmyJamesMode, isProductPitchOn } from '../shared/kvconfig';
import { pickProduct, productUtmLink, shouldPitchProduct } from '../shared/products';
import { preflight } from '../shared/preflight';
import { addProduct, clearJimmyMode, enableJimmyMode, makeCtx, resetDb, setGenerousRates, type TestCtx } from './helpers';
import type { DraftRow, Env, PostRow, ProductRow, ReplyRow } from '../shared/types';

const T0 = Date.UTC(2026, 0, 5, 10, 0, 0);
const T1 = T0 + 48 * 3_600_000;
const T2 = T1 + 73 * 3_600_000;

const PRODUCT = {
  id: 'prod_test_os',
  name: 'Operator OS',
  tagline: 'the playbook that buys founders their week back',
  description: 'Templates and systems for NZ operators.',
  url: 'https://jimmyjames.example/operator-os',
  price: '$49',
  priority: 3,
};

/** Fresh slate with Jimmy James mode ON, one product, product ratio pinned to 1. */
async function jimmySetup(ctx: TestCtx): Promise<void> {
  const { env } = ctx;
  await resetDb(env);
  await setGenerousRates(env);
  await clearJimmyMode(env);
  await enableJimmyMode(env);
  await env.CONFIG.put('cfg:product_ratio', '1');
  await env.CONFIG.put('cfg:echo', 'off');
  await env.CONFIG.put('cfg:sentinel', 'off');
  await env.CONFIG.delete('cfg:paused');
  await env.CONFIG.delete('cfg:copy_paste');
  await addProduct(env, PRODUCT);
}

/** Drive one signal to posted with Jimmy James mode on. */
async function jimmyToPosted(ctx: TestCtx): Promise<void> {
  const { env } = ctx;
  await runScout(env, T0);
  await forgeSignal(env, ctx.qIdeate.msgs[0]!.signalId, T0);
  for (const m of ctx.qRender.drain()) await renderDraft(env, m.draftId);
  for (const m of ctx.qSchedule.drain()) await schedulePost(env, m.draftId, T0);
  await dispatchDue(env, T1);
}

describe('Jimmy James mode switch', () => {
  it('defaults off, honours KV and the var fallback, and KV wins over the var', async () => {
    const { env } = makeCtx();
    await clearJimmyMode(env);
    expect(await isJimmyJamesMode(env)).toBe(false);

    const varEnv: Env = { ...env, JIMMY_JAMES_MODE: '1' };
    expect(await isJimmyJamesMode(varEnv)).toBe(true);

    await env.CONFIG.put('cfg:jimmy_james', 'off');
    expect(await isJimmyJamesMode(varEnv)).toBe(false); // explicit KV off beats the var

    await env.CONFIG.put('cfg:jimmy_james', 'on');
    expect(await isJimmyJamesMode(env)).toBe(true);
    await clearJimmyMode(env);
  });

  it('force-disables copy-paste so the engine posts as Jimmy via the API', async () => {
    const { env } = makeCtx();
    await clearJimmyMode(env);
    await env.CONFIG.put('cfg:copy_paste', 'on');
    expect(await isCopyPasteMode(env)).toBe(true);

    await enableJimmyMode(env);
    expect(await isCopyPasteMode(env)).toBe(false);

    await clearJimmyMode(env);
    await env.CONFIG.delete('cfg:copy_paste');
  });

  it('drives product pitching, with cfg:product_pitch as the explicit override', async () => {
    const { env } = makeCtx();
    await clearJimmyMode(env);
    expect(await isProductPitchOn(env)).toBe(false);
    await enableJimmyMode(env);
    expect(await isProductPitchOn(env)).toBe(true);
    await env.CONFIG.put('cfg:product_pitch', 'off');
    expect(await isProductPitchOn(env)).toBe(false); // explicit off wins even in Jimmy mode
    await clearJimmyMode(env);
    await env.CONFIG.put('cfg:product_pitch', 'on');
    expect(await isProductPitchOn(env)).toBe(true); // copy-paste users can opt in alone
    await env.CONFIG.delete('cfg:product_pitch');
  });

  it('preflight reports the mode and requires FB secrets while it is on', async () => {
    const { env } = makeCtx();
    await clearJimmyMode(env);
    await enableJimmyMode(env);
    try {
      const mock = await preflight(env, 'dispatch');
      expect(mock.jimmyJames).toBe(true);
      expect(mock.copyPaste).toBe(false);

      // Real mode: even with the copy-paste var on, Jimmy mode makes FB creds required.
      const realEnv: Env = { ...env, MOCK: undefined, COPY_PASTE_MODE: '1', PLATFORMS: 'facebook' };
      const real = await preflight(realEnv, 'dispatch');
      expect(real.jimmyJames).toBe(true);
      expect(real.copyPaste).toBe(false);
      expect(real.missing).toContain('FB_PAGE_ID');
      expect(real.missing).toContain('FB_PAGE_ACCESS_TOKEN');
    } finally {
      await clearJimmyMode(env);
    }
  });
});

describe('product rotation helpers', () => {
  it('shouldPitchProduct follows the ratio deterministically', () => {
    expect(shouldPitchProduct(42, 1)).toBe(true);
    expect(shouldPitchProduct(42, 0)).toBe(false);
    expect(shouldPitchProduct(10, 0.5)).toBe(true); // 10 < 50
    expect(shouldPitchProduct(90, 0.5)).toBe(false); // 90 >= 50
  });

  it('pickProduct weights the rotation by priority and is deterministic', () => {
    const mk = (id: string, priority: number): ProductRow => ({
      id,
      name: id,
      tagline: '',
      description: '',
      url: '',
      price: '',
      priority,
      status: 'active',
      created_at: 0,
      updated_at: 0,
    });
    const products = [mk('a', 3), mk('b', 1)];
    expect(pickProduct([], 7)).toBeNull();
    // 4 slots: a,a,a,b — seeds 0..2 hit a, seed 3 hits b, and repeats.
    expect(pickProduct(products, 0)!.id).toBe('a');
    expect(pickProduct(products, 3)!.id).toBe('b');
    expect(pickProduct(products, 3)!.id).toBe(pickProduct(products, 3)!.id);
  });

  it('productUtmLink appends attribution and keeps existing query strings', () => {
    const bare = productUtmLink({ url: 'https://x.example/p' }, { platform: 'facebook', campaignId: 'camp_1', content: 'd_1' });
    expect(bare).toContain('https://x.example/p?');
    expect(bare).toContain('utm_source=facebook');
    expect(bare).toContain('utm_medium=jimmy_james');
    expect(bare).toContain('utm_campaign=camp_1');
    expect(bare).toContain('utm_content=d_1');

    const withQuery = productUtmLink({ url: 'https://x.example/p?ref=1' }, { platform: 'tiktok' });
    expect(withQuery).toContain('?ref=1&');
    expect(withQuery).toContain('utm_campaign=jimmy_james');

    expect(productUtmLink({ url: '' }, { platform: 'facebook' })).toBe('');
  });
});

describe('Jimmy James mode end-to-end: post as Jimmy, market the product', () => {
  it('forges product drafts, auto-publishes them, and attributes posts to the product', async () => {
    const ctx = makeCtx();
    const { env } = ctx;
    await jimmySetup(ctx);
    try {
      await jimmyToPosted(ctx);

      const drafts = await env.DB.prepare('SELECT * FROM drafts').all<DraftRow>();
      expect(drafts.results!.length).toBe(4);
      for (const d of drafts.results!) {
        expect(d.product_id).toBe(PRODUCT.id);
        expect(d.body).toContain(PRODUCT.name);
        expect(d.body).toContain('utm_medium=jimmy_james');
        expect(d.body).toContain(`utm_content=${d.id}`);
      }

      // No pending_review purgatory: Jimmy mode publishes via the (mock) API.
      const posts = await env.DB.prepare('SELECT * FROM posts').all<PostRow>();
      expect(posts.results!.length).toBe(4);
      for (const p of posts.results!) {
        expect(p.status).toBe('posted');
        expect(p.product_id).toBe(PRODUCT.id);
        expect(p.external_id).toContain('mock_');
      }
    } finally {
      await clearJimmyMode(env);
    }
  });

  it('keeps organic content organic when the ratio says no', async () => {
    const ctx = makeCtx();
    const { env } = ctx;
    await jimmySetup(ctx);
    await env.CONFIG.put('cfg:product_ratio', '0');
    try {
      await runScout(env, T0);
      await forgeSignal(env, ctx.qIdeate.msgs[0]!.signalId, T0);
      const drafts = await env.DB.prepare('SELECT * FROM drafts').all<DraftRow>();
      expect(drafts.results!.length).toBe(4);
      for (const d of drafts.results!) {
        expect(d.product_id).toBeNull();
        expect(d.body).not.toContain(PRODUCT.name);
      }
    } finally {
      await clearJimmyMode(env);
    }
  });

  it('keeps up with engagement: auto-replies mention the product on genuine questions only', async () => {
    const ctx = makeCtx();
    const { env } = ctx;
    await jimmySetup(ctx);
    try {
      await jimmyToPosted(ctx);
      const out = await runEngage(env, T1);
      expect(out.commentsNew).toBeGreaterThan(0);
      expect(out.repliesDrafted).toBeGreaterThan(0);
      expect(out.posted).toBeGreaterThan(0); // replies go out via the API, no inbox purgatory

      const questionReplies = await env.DB.prepare(
        `SELECT r.* FROM replies r JOIN comments c ON c.id = r.comment_id WHERE c.classification='question'`
      ).all<ReplyRow>();
      expect(questionReplies.results!.length).toBeGreaterThan(0);
      for (const r of questionReplies.results!) {
        expect(r.text).toContain(PRODUCT.name);
        expect(r.text).not.toContain('http'); // replies never carry links
      }

      const otherReplies = await env.DB.prepare(
        `SELECT r.* FROM replies r JOIN comments c ON c.id = r.comment_id WHERE c.classification!='question'`
      ).all<ReplyRow>();
      for (const r of otherReplies.results!) expect(r.text).not.toContain(PRODUCT.name);
    } finally {
      await clearJimmyMode(env);
    }
  });

  it('reports per-product performance through /api/products', async () => {
    const ctx = makeCtx();
    const { env } = ctx;
    await jimmySetup(ctx);
    try {
      await jimmyToPosted(ctx);
      await runPulse(env, T2);

      const res = (await (await apiProducts(env)).json()) as {
        products: { id: string; name: string; posts_total: number; posts_posted: number; avg24: number | null }[];
      };
      const row = res.products.find((p) => p.id === PRODUCT.id);
      expect(row).toBeDefined();
      expect(row!.posts_total).toBe(4);
      expect(row!.posts_posted).toBe(4);
      expect(row!.avg24).toBeGreaterThan(0);
    } finally {
      await clearJimmyMode(env);
    }
  });
});

describe('studio product + mode APIs', () => {
  it('creates and updates products', async () => {
    const { env } = makeCtx();
    await resetDb(env);

    const created = (await (
      await createProduct(env, { name: 'Ledger Kit', tagline: 'books without the bookkeeper', url: 'https://x.example/lk', priority: '2' })
    ).json()) as { ok: boolean; id: string };
    expect(created.ok).toBe(true);

    const row = await env.DB.prepare('SELECT * FROM products WHERE id=?').bind(created.id).first<ProductRow>();
    expect(row?.name).toBe('Ledger Kit');
    expect(row?.priority).toBe(2);
    expect(row?.status).toBe('active');

    const updated = (await (
      await updateProduct(env, { id: created.id, name: 'Ledger Kit v2', tagline: '', description: '', url: '', price: '', priority: '5', status: 'archived' })
    ).json()) as { ok: boolean };
    expect(updated.ok).toBe(true);
    const row2 = await env.DB.prepare('SELECT * FROM products WHERE id=?').bind(created.id).first<ProductRow>();
    expect(row2?.name).toBe('Ledger Kit v2');
    expect(row2?.priority).toBe(5);
    expect(row2?.status).toBe('archived');

    const bad = await createProduct(env, {});
    expect(bad.status).toBe(400);
  });

  it('flips Jimmy James mode from the studio', async () => {
    const { env } = makeCtx();
    await clearJimmyMode(env);
    try {
      const on = (await (await setMode(env, { jimmyJames: 'on' })).json()) as { ok: boolean };
      expect(on.ok).toBe(true);
      expect(await isJimmyJamesMode(env)).toBe(true);

      const off = (await (await setMode(env, { jimmyJames: 'off' })).json()) as { ok: boolean };
      expect(off.ok).toBe(true);
      expect(await isJimmyJamesMode(env)).toBe(false);

      const bad = await setMode(env, {});
      expect(bad.status).toBe(400);
    } finally {
      await clearJimmyMode(env);
    }
  });
});
