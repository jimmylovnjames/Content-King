# Jimmy James — Content Studio

Research → draft → **you copy-paste** → track results → reply with a **tiny local LLM** trained on your voice.

Auto-posting to Facebook is **off** (`COPY_PASTE_MODE=1`). Everything runs through the studio.

## Live

**Studio:** https://ce-studio.3ainewzealand.workers.dev/

| Tab | What you do |
|---|---|
| Overview | Scoreboard + what the loop currently believes |
| Copy queue | One-tap copy captions → paste into Facebook → “I posted this” |
| Campaigns | Shape brief / tone / CTA for the next batch |
| Replies | Copy suggested replies (cloud or local Jimmy LLM) |
| Analytics | Posts, arm beliefs, manual metrics logging |

## Pipeline (still on Cloudflare)

```
scout → forge → render → dispatch (queues into Copy queue, no API publish)
pulse / harvest keep learning + leads
engage drafts reply suggestions into the inbox
studio = your control surface
```

## Local LLM (comment replies in your voice)

```bash
ollama pull qwen2.5:0.5b
ollama create jimmy -f local/Modelfile
# edit local/corpus/jimmy.md with your real posts/replies
export STUDIO_URL=https://ce-studio.3ainewzealand.workers.dev
export STUDIO_TOKEN=...   # optional until you set the secret
npm run llm:sync
```

Details: `local/README.md`

## Premium features

- **Analytics API** — machine-readable JSON on the pulse worker: `GET /api/summary`, `/api/leaderboard`, `/api/funnel`, `/api/spend`.
- **Statistical significance** — arm "winners" are now decided by a two-sample z-test (`shared/stats.ts`), not a hand-tuned ratio. The studio insights and the pulse dashboard only call a winner (`✓`) when the lead is credible.
- **Multi-channel alerts** — every alert fans out to ntfy **and** a Slack / Discord / generic webhook (`ALERT_WEBHOOK_URL`).
- **Weekly digest** — a plain-English recap (top post, current playbook, leads, spend, anomalies) pushed every Monday, or on demand via `POST /digest` on pulse.

## Outside-the-square

- **Echo — the content flywheel.** When a post's 24h engagement is a genuine outlier, the engine spawns a follow-up signal from that winner straight into the ideate queue, so forge builds a fresh variant group on the hot angle. Bounded by a threshold + daily cap, idempotent per post. Toggle: `cfg:echo`.
- **Sentinel — shadowban radar.** Keeps a rolling per-platform engagement baseline and flags any post that lands far below it (possible throttling/shadowban), records it, fires a high-priority alert, and can auto-raise the review gate. Toggle: `cfg:sentinel`.

## Operations

- **Kill-switch:** `wrangler kv key put --binding CONFIG cfg:paused on` instantly stops every spending + publishing stage (scout keeps observing). Set `off` to resume — queued work retries automatically.
- **Preflight:** `GET /preflight` on any worker reports readiness (present/missing config, never secret values). `./scripts/preflight.sh` bundles every worker (`wrangler deploy --dry-run`) and, with `BASE_SUFFIX` set, checks the live endpoints.
- **Secrets:** `./scripts/set-secrets.sh` pushes only the env vars you've set, to only the workers that use them.

## Dev

```bash
npm install
npm test
npm run typecheck
./scripts/preflight.sh   # bundle-check every worker
npm run deploy:all
```

See `docs/RUNBOOK.md` and `SECRETS.md`. Facebook API tokens are optional while copy-paste mode is on.
