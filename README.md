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

## Guardrails baked in

- Official platform APIs only; no scraping, no engagement *manipulation* (no auto-follow/like/DM), one account per platform.
- Automated comment replies happen only on **our own posts**, skip spam/hostile comments, max one reply per comment, and are Facebook-only in real mode (TikTok has no official comment API for standard apps).
- Human review gate on publish **and** on auto-replies (default ON) with one-tap approve.
- Every post needs a slot from `RateGovernorDO` (per-hour/per-day budgets, spacing + jitter).
- KV-backed daily spend ceiling — hard stop + push notification at 80%.
- NZ Privacy Act 2020 / GDPR: provenance on every enriched field, `/leads/forget` deletion endpoint.
