# content-engine

An autonomous social content loop on Cloudflare Workers: it **researches** trending signals,
**generates** platform-native variants (Facebook + TikTok), **renders** media, **schedules and
posts** through official APIs behind a human review gate, **measures** results at fixed
offsets, **learns** which hooks/formats/CTAs/hours work via Thompson sampling, and
**converts engagers into enriched, ICP-scored leads**.

## Layout

```
workers/scout      cron */30  — signals from RSS/HN/Reddit → D1.signals → Q:ce-ideate
workers/forge      queue      — LLM: 4 variants per signal, one varied dimension → D1.drafts
workers/render     queue      — deterministic template media → R2 → D1.assets
workers/dispatch   cron */5   — review gate, RateGovernorDO slot, official-API posting
workers/pulse      cron 0 *   — metrics at t+1h/6h/24h/72h, learnings, /dashboard
workers/harvest    cron 0 */6 — engagers → enrich cascade → ICP score → Q:ce-outbound
workers/engage     cron */15  — comments on our posts → classify → LLM reply → review gate → governed send
shared/            — logging, budget, bandit, platform adapters (FB Graph, TikTok), mock mode
migrations/        — D1 schema        seed/ — 3 sample signals
config/            — sources.json, icp.json
docs/              — RUNBOOK.md, LEARNING.md          SECRETS.md — every secret, explained
```

## Quick start (no credentials needed)

```bash
npm install
npm test          # MOCK=1 end-to-end: signal → 4 drafts → 4 assets → 4 posts → metrics → learnings → lead
npm run typecheck
```

Provisioning, secrets, deployment and operations: see `docs/RUNBOOK.md` and `SECRETS.md`.

## Autonomous mode (current defaults)

The loop runs fully hands-off: **no review gates** (posts and replies publish automatically),
**no signal floor** (velocity floor 0), **no reply filtering** (every comment gets a reply
except our own — that would self-loop), and generous posting/reply budgets. Everything is an
opt-in KV toggle if you ever want a gate back (`cfg:review_mode:<p>`, `cfg:reply_mode:<p>`,
`cfg:reply_filter`, `cfg:velocity_floor`) — no redeploy needed.

What remains, and why:

- **Daily spend ceiling** (`DAILY_BUDGET_USD`, default $10/day) — hard stop + push at 80%.
  Kept because removing it risks unbounded LLM/enrichment spend; raising it is one var.
- **RateGovernorDO throttle** — loose defaults (fb 10 posts/h, 60 replies/h), but the slot
  mechanism stays: it's what keeps the account under platform API rate limits and out of
  automated-behavior flags. Set any numbers via `cfg:rate:<p>` / `cfg:reply_rate:<p>`.
- **Official APIs only** — TikTok exposes no comment/engager API to standard apps, so those
  paths no-op on TikTok; there is no API-side way around that.
- `/leads/forget` + provenance fields — legally required (NZ Privacy Act / GDPR), costs nothing.
