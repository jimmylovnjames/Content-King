import { BRAND } from '../../../shared/brand';
import { isCopyPasteMode } from '../../../shared/kvconfig';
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
  const body = `
<section class="hero">
  <h1>${esc(BRAND.name)}</h1>
  <p>${esc(BRAND.tagline)} Pipeline finds the angles — you paste the winners. ${copyMode ? 'Copy-paste mode is on.' : 'API publish mode is on.'}</p>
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
