import { dailyBudgetUsd, spendToday } from '../../../shared/budget';
import { isReviewMode } from '../../../shared/kvconfig';
import { pickWinner, type ArmStat } from '../../../shared/stats';
import { platformsFor, type Env } from '../../../shared/types';

/**
 * /dashboard — server-rendered HTML, no build step, mobile-first.
 * Last 20 posts + engagement, current arm beliefs, lead count, spend today.
 */

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

interface PostView {
  id: string;
  platform: string;
  status: string;
  posted_at: number | null;
  permalink: string | null;
  hook: string;
  angle: string;
  score: number | null;
}

interface BeliefView {
  dimension: string;
  arm: string;
  n: number;
  mean: number;
  stderr: number;
}

export async function dashboard(env: Env): Promise<Response> {
  const posts = await env.DB.prepare(
    `SELECT p.id, p.platform, p.status, p.posted_at, p.permalink, d.hook, d.angle,
            (SELECT m.engagement_score FROM metrics m WHERE m.post_id = p.id ORDER BY m.t_offset DESC LIMIT 1) AS score
     FROM posts p JOIN drafts d ON d.id = p.draft_id
     ORDER BY COALESCE(p.posted_at, p.scheduled_at) DESC LIMIT 20`
  ).all<PostView>();

  const beliefs = await env.DB.prepare('SELECT dimension, arm, n, mean, stderr FROM learnings ORDER BY dimension, mean DESC').all<BeliefView>();
  // Significant winner per dimension (statistical, not just top mean).
  const byDim = new Map<string, ArmStat[]>();
  for (const b of beliefs.results ?? []) {
    const list = byDim.get(b.dimension) ?? [];
    list.push(b);
    byDim.set(b.dimension, list);
  }
  const winnerArm = new Map<string, string>();
  for (const [dim, arms] of byDim) {
    const w = pickWinner(dim, arms);
    if (w.significant && w.best) winnerArm.set(dim, w.best.arm);
  }
  const anomalies = await env.DB.prepare(
    'SELECT post_id, platform, kind, ratio, detail, created_at FROM anomalies ORDER BY created_at DESC LIMIT 10'
  ).all<{ post_id: string; platform: string; kind: string; ratio: number; detail: string; created_at: number }>();
  const anomalyCount = (anomalies.results ?? []).length;
  const leadCount = (await env.DB.prepare('SELECT COUNT(*) AS c FROM leads').first<{ c: number }>())?.c ?? 0;
  const qualified = (await env.DB.prepare("SELECT COUNT(*) AS c FROM leads WHERE status='qualified'").first<{ c: number }>())?.c ?? 0;
  const repliesPosted = (await env.DB.prepare("SELECT COUNT(*) AS c FROM replies WHERE status='posted'").first<{ c: number }>())?.c ?? 0;
  const repliesPending = (await env.DB.prepare("SELECT COUNT(*) AS c FROM replies WHERE status='pending_review'").first<{ c: number }>())?.c ?? 0;
  const spent = await spendToday(env);
  const budget = dailyBudgetUsd(env);
  const reviewBadges = await Promise.all(
    platformsFor(env).map(async (p) => `<span class="badge">${p}: review ${(await isReviewMode(env, p)) ? 'ON' : 'off'}</span>`)
  );

  const postRows = (posts.results ?? [])
    .map(
      (p) => `<tr>
  <td><span class="pf pf-${esc(p.platform)}">${esc(p.platform)}</span></td>
  <td class="hook">${p.permalink ? `<a href="${esc(p.permalink)}">${esc(p.hook)}</a>` : esc(p.hook)}<div class="sub">${esc(p.angle)}</div></td>
  <td>${esc(p.status)}</td>
  <td class="num">${p.score != null ? p.score.toFixed(3) : '—'}</td>
</tr>`
    )
    .join('');

  const beliefRows = (beliefs.results ?? [])
    .map((b) => {
      const win = winnerArm.get(b.dimension) === b.arm ? ' <span class="win">✓ winner</span>' : '';
      return `<tr><td>${esc(b.dimension)}</td><td>${esc(b.arm)}${win}</td><td class="num">${b.n}</td>
  <td class="num">${b.mean.toFixed(3)} ± ${b.stderr.toFixed(3)}</td>
  <td><div class="bar"><div style="width:${Math.min(100, Math.round(b.mean * 100))}%"></div></div></td></tr>`;
    })
    .join('');

  const anomalyRows = (anomalies.results ?? [])
    .map(
      (a) => `<tr><td><span class="pf pf-${esc(a.platform)}">${esc(a.platform)}</span></td>
  <td class="hook">${esc(a.detail)}<div class="sub">${esc(a.post_id)}</div></td>
  <td class="num">${(a.ratio * 100).toFixed(0)}%</td></tr>`
    )
    .join('');

  const spendPct = Math.min(100, Math.round((spent / budget) * 100));
  const html = `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>content-engine</title><style>
:root{color-scheme:dark}body{font-family:system-ui,sans-serif;margin:0;padding:12px;background:#0f172a;color:#f8fafc}
h1{font-size:20px}h2{font-size:15px;color:#94a3b8;margin:20px 0 8px}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:8px}
.card{background:#1e293b;border-radius:12px;padding:12px}.card .big{font-size:24px;font-weight:800}
.card .lbl{color:#94a3b8;font-size:12px}
table{width:100%;border-collapse:collapse;font-size:13px}td,th{padding:8px 6px;border-bottom:1px solid #334155;text-align:left;vertical-align:top}
.num{text-align:right;white-space:nowrap}.sub{color:#64748b;font-size:11px}.hook a{color:#7dd3fc;text-decoration:none}
.pf{padding:2px 8px;border-radius:99px;font-size:11px;background:#334155}.pf-facebook{background:#1d4ed8}.pf-tiktok{background:#be123c}
.bar{background:#334155;border-radius:99px;height:8px;min-width:60px}.bar div{background:#38bdf8;height:8px;border-radius:99px}
.badge{display:inline-block;background:#334155;padding:4px 10px;border-radius:99px;font-size:11px;margin-right:6px}
.win{background:#166534;color:#dcfce7;padding:1px 6px;border-radius:99px;font-size:10px;margin-left:6px}
.alert{color:#fca5a5}
.spend{background:#334155;border-radius:99px;height:10px;margin-top:6px}.spend div{background:${spendPct >= 80 ? '#ef4444' : '#22c55e'};height:10px;border-radius:99px;width:${spendPct}%}
</style></head><body>
<h1>content-engine</h1>
<div>${reviewBadges.join(' ')}</div>
<div class="cards" style="margin-top:12px">
  <div class="card"><div class="big">${(posts.results ?? []).length}</div><div class="lbl">recent posts</div></div>
  <div class="card"><div class="big">${leadCount}</div><div class="lbl">leads (${qualified} qualified)</div></div>
  <div class="card"><div class="big">${repliesPosted}</div><div class="lbl">replies sent (${repliesPending} awaiting review)</div></div>
  <div class="card"><div class="big ${anomalyCount ? 'alert' : ''}">${anomalyCount}</div><div class="lbl">sentinel alerts</div></div>
  <div class="card"><div class="big">$${spent.toFixed(2)}</div><div class="lbl">spend today / $${budget.toFixed(0)}</div><div class="spend"><div></div></div></div>
</div>
<h2>Last 20 posts</h2>
<table><thead><tr><th>pf</th><th>hook</th><th>status</th><th class="num">score</th></tr></thead><tbody>${postRows || '<tr><td colspan="4">No posts yet.</td></tr>'}</tbody></table>
<h2>Arm beliefs (what the loop currently thinks works)</h2>
<table><thead><tr><th>dimension</th><th>arm</th><th class="num">n</th><th class="num">mean ± se</th><th></th></tr></thead><tbody>${beliefRows || '<tr><td colspan="5">No learnings yet — waiting for 24h outcomes.</td></tr>'}</tbody></table>
<h2>Sentinel — engagement anomalies (possible shadowban / throttling)</h2>
<table><thead><tr><th>pf</th><th>detail</th><th class="num">vs base</th></tr></thead><tbody>${anomalyRows || '<tr><td colspan="3">No anomalies — reach looks normal.</td></tr>'}</tbody></table>
</body></html>`;
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } });
}
