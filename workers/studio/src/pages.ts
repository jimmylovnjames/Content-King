import { BRAND } from '../../../shared/brand';
import { isAutoEngageOn, isCopyPasteMode, isJimmyJamesMode } from '../../../shared/kvconfig';
import type { Env } from '../../../shared/types';
import * as data from './data';
import { esc, page } from './layout';

function tokenQ(token: string): string {
  return token ? `?token=${encodeURIComponent(token)}` : '';
}

export async function overview(env: Env, token: string): Promise<Response> {
  const s = await data.stats(env);
  const beliefs = (await data.beliefs(env)).results ?? [];
  const insights = data.insightsFromBeliefs(beliefs as { dimension: string; arm: string; n: number; mean: number; stderr: number }[]);
  const copyMode = await isCopyPasteMode(env);
  const jimmy = await isJimmyJamesMode(env);
  const modeLine = jimmy
    ? '<b>Jimmy James mode is ON</b> — the engine posts to your Facebook page as you, answers comments, and markets your products.'
    : copyMode
      ? 'Copy-paste mode is on — you paste the winners.'
      : 'API publish mode is on.';
  const modeToggle = jimmy
    ? `<button type="button" class="danger" onclick="postForm('/api/mode',{jimmyJames:'off'})">Turn Jimmy James mode off</button>`
    : `<button type="button" onclick="if(confirm('Jimmy James mode posts to your Facebook page as you, auto-replies to comments, and pitches your products. FB page secrets must be set. Turn it on?')) postForm('/api/mode',{jimmyJames:'on'})">Turn Jimmy James mode on</button>`;

  // Replies can run autonomously on their own, without handing over publishing.
  const autoEngage = await isAutoEngageOn(env);
  const engageLine = autoEngage
    ? 'Autonomous replies are <b>ON</b> — comments on your live posts get answered without you.'
    : 'Autonomous replies are off — replies wait in the copy queue for you.';
  const engageToggle = jimmy
    ? '' // Jimmy James mode already implies auto-replies; one switch is enough.
    : autoEngage
      ? `<button type="button" class="danger" onclick="postForm('/api/mode',{autoEngage:'off'})">Stop auto-replying</button>`
      : `<button type="button" onclick="if(confirm('Replies to comments on your live posts will send automatically via the Facebook API. Your posts stay copy-paste. FB page secrets must be set. Turn it on?')) postForm('/api/mode',{autoEngage:'on'})">Auto-reply to comments</button>`;
  const body = `
<section class="hero">
  <h1>${esc(BRAND.name)}</h1>
  <p>${esc(BRAND.tagline)} Pipeline finds the angles. ${modeLine}</p>
  <p>${engageLine}</p>
  <div class="actions" style="margin-top:14px">${modeToggle} ${engageToggle}</div>
</section>
<div class="grid">
  <div class="stat"><b>${s.ready}</b><span>ready to copy</span></div>
  <div class="stat"><b>${s.posted}</b><span>marked posted</span></div>
  <div class="stat"><b>${s.replies}</b><span>replies to paste</span></div>
  <div class="stat"><b>${s.avg24.toFixed(2)}</b><span>avg 24h score</span></div>
  <div class="stat"><b>${s.leads}</b><span>leads captured</span></div>
  <div class="stat"><b>$${s.spend.toFixed(2)}</b><span>spend / $${s.budget}</span></div>
</div>
<section class="section">
  <h2>What the loop believes</h2>
  <p class="sub">Plain-English reads from your experiment arms — use these to shape the next campaign.</p>
  ${insights.map((i) => `<div class="insight">${esc(i)}</div>`).join('')}
  <p style="margin-top:18px"><a class="btn" href="/queue${tokenQ(token)}">Open copy queue →</a>
  <a class="btn secondary" href="/campaigns${tokenQ(token)}">Shape a campaign</a></p>
</section>`;
  return page({ title: 'Overview', path: '/', token, body });
}

export async function queuePage(env: Env, token: string): Promise<Response> {
  const rows = (await data.copyQueue(env)).results ?? [];
  const items = rows
    .map((r: Record<string, unknown>, idx: number) => {
      const id = `copy-${idx}`;
      const caption = `${r.hook}\n\n${r.body}\n\n${r.cta}`;
      return `<article class="item copy">
  <div>
    <div class="meta">
      <span class="pill">${esc(String(r.platform))}</span>
      <span class="pill">${esc(String(r.campaign_name ?? 'no campaign'))}</span>
      <span class="pill">${esc(String(r.angle))}</span>
      <span class="pill">due ${new Date(Number(r.scheduled_at)).toISOString().slice(0, 16)}Z</span>
    </div>
    <h3 class="hook">${esc(String(r.hook))}</h3>
    <div class="body" id="${id}">${esc(caption)}</div>
    <div class="actions" style="margin-top:12px">
      <button type="button" onclick="copyText('${id}')">Copy caption</button>
      <button type="button" class="secondary" onclick="postForm('/api/mark-posted',{postId:'${esc(String(r.post_id))}',permalink:prompt('Paste the Facebook post URL after you publish')||''})">I posted this</button>
      <button type="button" class="danger" onclick="postForm('/api/reject-post',{postId:'${esc(String(r.post_id))}'})">Skip</button>
    </div>
  </div>
  <div class="media">${r.r2_key ? `Media key<br><code>${esc(String(r.r2_key))}</code><br><span class="muted">Download from R2 / open MEDIA_PUBLIC_BASE</span>` : 'No media'}</div>
</article>`;
    })
    .join('');
  const body = `
<section class="hero">
  <h1>Copy queue</h1>
  <p>One tap to copy. Paste into Facebook. Come back and hit <b>I posted this</b> with the link so analytics can track it.</p>
</section>
<div class="row">${items || '<p class="muted">Queue empty — run scout to generate the next batch.</p>'}</div>`;
  return page({ title: 'Copy queue', path: '/queue', token, body });
}

export async function campaignsPage(env: Env, token: string): Promise<Response> {
  const rows = (await data.campaigns(env)).results ?? [];
  const cards = rows
    .map((c) => {
      return `<article class="item">
  <div class="meta"><span class="pill">${esc(c.status)}</span><span class="pill">${esc(c.tone)}</span><span class="pill">cta=${esc(c.cta_pref)}</span></div>
  <h3 class="hook">${esc(c.name)}</h3>
  <p class="muted">${esc(c.goal)}</p>
  <p>${esc(c.brief)}</p>
  <details>
    <summary>Shape this campaign</summary>
    <form class="form-grid" style="margin-top:12px" onsubmit="event.preventDefault(); postForm('/api/campaigns/update', Object.fromEntries(new FormData(this)));">
      <input type="hidden" name="id" value="${esc(c.id)}">
      <div><label>Name</label><input name="name" value="${esc(c.name)}"></div>
      <div><label>Status</label>
        <select name="status"><option ${c.status === 'active' ? 'selected' : ''}>active</option><option ${c.status === 'paused' ? 'selected' : ''}>paused</option><option ${c.status === 'archived' ? 'selected' : ''}>archived</option></select>
      </div>
      <div style="grid-column:1/-1"><label>Goal</label><input name="goal" value="${esc(c.goal)}"></div>
      <div style="grid-column:1/-1"><label>Brief (steers forge + local LLM)</label><textarea name="brief" rows="4">${esc(c.brief)}</textarea></div>
      <div><label>Tone</label><input name="tone" value="${esc(c.tone)}"></div>
      <div><label>Preferred CTA arm</label><input name="cta_pref" value="${esc(c.cta_pref)}"></div>
      <div><button type="submit">Save shape</button></div>
    </form>
  </details>
</article>`;
    })
    .join('');
  const body = `
<section class="hero">
  <h1>Campaigns</h1>
  <p>Shape the brief, tone, and CTA preference. The next forge run pulls the active campaign into every draft.</p>
</section>
<section class="section">
  <h2>New campaign</h2>
  <form class="form-grid two item" onsubmit="event.preventDefault(); postForm('/api/campaigns/create', Object.fromEntries(new FormData(this)));">
    <div><label>Name</label><input name="name" required placeholder="e.g. April operator tips"></div>
    <div><label>Tone</label><input name="tone" value="direct"></div>
    <div style="grid-column:1/-1"><label>Goal</label><input name="goal" placeholder="What does winning look like?"></div>
    <div style="grid-column:1/-1"><label>Brief</label><textarea name="brief" rows="3" placeholder="Topics to lean into, phrases to use, things to avoid..."></textarea></div>
    <div><label>CTA pref</label><input name="cta_pref" value="comment_prompt"></div>
    <div><button type="submit">Create & activate</button></div>
  </form>
</section>
<section class="section"><h2>All campaigns</h2><div class="row">${cards}</div></section>`;
  return page({ title: 'Campaigns', path: '/campaigns', token, body });
}

export async function productsPage(env: Env, token: string): Promise<Response> {
  const rows = (await data.productsWithStats(env)).results ?? [];
  const jimmy = await isJimmyJamesMode(env);
  const cards = rows
    .map((p) => {
      const avg = p.avg24 != null ? Number(p.avg24).toFixed(3) : '—';
      return `<article class="item">
  <div class="meta">
    <span class="pill">${esc(p.status)}</span>
    <span class="pill">priority ${p.priority}</span>
    <span class="pill">${p.posts_posted}/${p.posts_total} posts live</span>
    <span class="pill">avg 24h ${avg}</span>
  </div>
  <h3 class="hook">${esc(p.name)}${p.price ? ` <span class="muted">· ${esc(p.price)}</span>` : ''}</h3>
  <p class="muted">${esc(p.tagline)}</p>
  <p>${esc(p.description)}</p>
  ${p.url ? `<p><a href="${esc(p.url)}" target="_blank" rel="noreferrer">${esc(p.url)}</a></p>` : ''}
  <details>
    <summary>Edit product</summary>
    <form class="form-grid two" style="margin-top:12px" onsubmit="event.preventDefault(); postForm('/api/products/update', Object.fromEntries(new FormData(this)));">
      <input type="hidden" name="id" value="${esc(p.id)}">
      <div><label>Name</label><input name="name" value="${esc(p.name)}"></div>
      <div><label>Price</label><input name="price" value="${esc(p.price)}"></div>
      <div style="grid-column:1/-1"><label>Tagline (one-line pitch woven into posts)</label><input name="tagline" value="${esc(p.tagline)}"></div>
      <div style="grid-column:1/-1"><label>Description (context for the LLM)</label><textarea name="description" rows="3">${esc(p.description)}</textarea></div>
      <div style="grid-column:1/-1"><label>Landing page URL (UTM tags are added automatically)</label><input name="url" value="${esc(p.url)}"></div>
      <div><label>Priority (higher = featured more)</label><input name="priority" type="number" min="1" value="${p.priority}"></div>
      <div><label>Status</label>
        <select name="status"><option ${p.status === 'active' ? 'selected' : ''}>active</option><option ${p.status === 'archived' ? 'selected' : ''}>archived</option></select>
      </div>
      <div><button type="submit">Save product</button></div>
    </form>
  </details>
</article>`;
    })
    .join('');
  const body = `
<section class="hero">
  <h1>Products</h1>
  <p>Your catalogue. ${jimmy ? 'Jimmy James mode is on — roughly one in three posts markets one of these, weighted by priority, with UTM-tagged links.' : 'Turn on Jimmy James mode (Overview) or set <code>cfg:product_pitch=on</code> and forge starts marketing these in posts.'}</p>
</section>
<section class="section">
  <h2>New product</h2>
  <form class="form-grid two item" onsubmit="event.preventDefault(); postForm('/api/products/create', Object.fromEntries(new FormData(this)));">
    <div><label>Name</label><input name="name" required placeholder="e.g. Operator OS"></div>
    <div><label>Price</label><input name="price" placeholder="e.g. $49 or from $19/mo"></div>
    <div style="grid-column:1/-1"><label>Tagline</label><input name="tagline" placeholder="One line that sells it"></div>
    <div style="grid-column:1/-1"><label>Description</label><textarea name="description" rows="3" placeholder="What it does, who it's for, why it wins..."></textarea></div>
    <div style="grid-column:1/-1"><label>Landing page URL</label><input name="url" placeholder="https://..."></div>
    <div><label>Priority</label><input name="priority" type="number" min="1" value="1"></div>
    <div><button type="submit">Add product</button></div>
  </form>
</section>
<section class="section"><h2>Catalogue</h2><div class="row">${cards || '<p class="muted">No products yet — add your first one and the engine starts selling it.</p>'}</div></section>`;
  return page({ title: 'Products', path: '/products', token, body });
}

export async function inboxPage(env: Env, token: string): Promise<Response> {
  const rows = (await data.replyInbox(env)).results ?? [];
  const items = rows
    .map((r: Record<string, unknown>, idx: number) => {
      const id = `reply-${idx}`;
      return `<article class="item">
  <div class="meta">
    <span class="pill">${esc(String(r.platform))}</span>
    <span class="pill">${esc(String(r.classification))}</span>
    <span class="pill">@${esc(String(r.author_handle))}</span>
    <span class="pill">${esc(String(r.source ?? 'cloud'))}${r.suggested_by ? ' · ' + esc(String(r.suggested_by)) : ''}</span>
  </div>
  <p class="muted">On: ${esc(String(r.post_hook))}</p>
  <p><b>Them:</b> ${esc(String(r.comment_text))}</p>
  <div class="body" id="${id}">${esc(String(r.reply_text))}</div>
  <div class="actions">
    <button type="button" onclick="copyText('${id}')">Copy reply</button>
    <button type="button" class="secondary" onclick="postForm('/api/mark-replied',{replyId:'${esc(String(r.reply_id))}'})">I replied</button>
    <button type="button" class="danger" onclick="postForm('/api/reject-reply',{replyId:'${esc(String(r.reply_id))}'})">Discard</button>
  </div>
</article>`;
    })
    .join('');
  const body = `
<section class="hero">
  <h1>Reply inbox</h1>
  <p>Suggestions from the cloud or your <b>local Jimmy LLM</b>. Copy → paste into Facebook → mark done. Run <code>npm run llm:sync</code> on your machine to refresh suggestions from your voice.</p>
</section>
<section class="section item">
  <h2>Paste a comment manually</h2>
  <p class="sub">No Facebook API needed — drop comments you see on the page.</p>
  <form class="form-grid two" onsubmit="event.preventDefault(); postForm('/api/comments/ingest', Object.fromEntries(new FormData(this)));">
    <div><label>Post ID</label><input name="postId" required placeholder="p_..."></div>
    <div><label>Author handle</label><input name="authorHandle" required placeholder="@name"></div>
    <div style="grid-column:1/-1"><label>Comment</label><textarea name="text" rows="3" required></textarea></div>
    <div><button type="submit">Add to inbox</button></div>
  </form>
</section>
<div class="row" style="margin-top:18px">${items || '<p class="muted">No pending replies.</p>'}</div>`;
  return page({ title: 'Replies', path: '/inbox', token, body });
}

export async function analyticsPage(env: Env, token: string): Promise<Response> {
  const posts = (await data.recentPosted(env)).results ?? [];
  const beliefs = (await data.beliefs(env)).results ?? [];
  const insights = data.insightsFromBeliefs(beliefs as { dimension: string; arm: string; n: number; mean: number; stderr: number }[]);
  const postRows = posts
    .map((p: Record<string, unknown>) => {
      const score = p.score24 != null ? Number(p.score24).toFixed(3) : '—';
      const link = p.permalink ? `<a href="${esc(String(p.permalink))}" target="_blank" rel="noreferrer">${esc(String(p.hook))}</a>` : esc(String(p.hook));
      return `<tr><td>${esc(String(p.platform))}</td><td>${link}<div class="muted">${esc(String(p.angle))}</div></td><td>${p.likes ?? '—'}</td><td>${p.comments ?? '—'}</td><td>${p.shares ?? '—'}</td><td>${score}</td></tr>`;
    })
    .join('');
  const beliefRows = beliefs
    .map((b: Record<string, unknown>) => {
      const mean = Number(b.mean);
      const pct = Math.max(4, Math.min(100, Math.round(mean * 100)));
      return `<tr><td>${esc(String(b.dimension))}</td><td>${esc(String(b.arm))}</td><td>${b.n}</td><td>${mean.toFixed(3)} ± ${Number(b.stderr).toFixed(3)}</td><td><div class="bar"><i style="width:${pct}%"></i></div></td></tr>`;
    })
    .join('');
  const body = `
<section class="hero">
  <h1>Analytics</h1>
  <p>Performance of what you actually posted, plus the experiment arms the loop is learning from.</p>
</section>
<section class="section">
  <h2>Insights</h2>
  ${insights.map((i) => `<div class="insight">${esc(i)}</div>`).join('')}
</section>
<section class="section">
  <h2>Recent posts</h2>
  <table><thead><tr><th>pf</th><th>hook</th><th>likes</th><th>comments</th><th>shares</th><th>24h</th></tr></thead><tbody>${postRows || '<tr><td colspan="6">Nothing posted yet.</td></tr>'}</tbody></table>
</section>
<section class="section">
  <h2>Arm beliefs</h2>
  <table><thead><tr><th>dimension</th><th>arm</th><th>n</th><th>mean ± se</th><th></th></tr></thead><tbody>${beliefRows || '<tr><td colspan="5">Waiting on outcomes.</td></tr>'}</tbody></table>
</section>
<section class="section item">
  <h2>Log manual metrics</h2>
  <p class="sub">Paste numbers from Facebook insights for a post you marked as posted.</p>
  <form class="form-grid two" onsubmit="event.preventDefault(); const f=Object.fromEntries(new FormData(this)); ['impressions','likes','comments','shares','saves','views'].forEach(k=>f[k]=Number(f[k]||0)); postForm('/api/metrics',f);">
    <div><label>Post ID</label><input name="postId" required></div>
    <div><label>Hours after post</label><select name="tOffset"><option>1</option><option selected>24</option><option>72</option></select></div>
    <div><label>Impressions</label><input name="impressions" type="number" value="0"></div>
    <div><label>Likes</label><input name="likes" type="number" value="0"></div>
    <div><label>Comments</label><input name="comments" type="number" value="0"></div>
    <div><label>Shares</label><input name="shares" type="number" value="0"></div>
    <div><button type="submit">Save snapshot</button></div>
  </form>
</section>`;
  return page({ title: 'Analytics', path: '/analytics', token, body });
}
