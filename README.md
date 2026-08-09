# Jimmy James — Content Studio

Research → draft → **you copy-paste** → track results → reply with a **tiny local LLM** trained on your voice.

Auto-posting to Facebook is **off** (`COPY_PASTE_MODE=1`). Everything runs through the studio — until you flip **Jimmy James mode**.

## Autonomous engagement replies

Answering comments is on its own switch, separate from publishing — so you can keep pasting posts yourself while the engine keeps up with the comments:

```bash
wrangler kv key put --binding CONFIG "cfg:auto_engage" "on"
```

Or studio Overview → *Auto-reply to comments*. Needs the Facebook page secrets and `MOCK=0`; check `GET /preflight` on the engage worker first. Every other guard still applies — `cfg:reply_mode:<platform>` can hold replies for review, `cfg:reply_filter` skips spam/hostile, one reply per comment ever, your own comments are never answered, and each send has to win a rate-governor slot. `cfg:auto_engage=off` stops replies alone; `cfg:paused=on` stops everything.

## Jimmy James mode

One switch (studio Overview → *Turn Jimmy James mode on*, or `cfg:jimmy_james=on` in KV) that runs the whole engine **as you**:

- **Posts as you** — copy-paste is force-disabled; dispatch publishes straight to your Facebook page via the API (page secrets required, see `SECRETS.md`).
- **Keeps up with engagement** — engage auto-sends replies to comments on your posts; pulse keeps pulling metrics at 1/6/24/72h. Review gates (`cfg:review_mode` / `cfg:reply_mode`) are still honoured, so Sentinel auto-protect keeps working.
- **Actively markets your products** — add your catalogue on the studio **Products** tab. Roughly one in three posts (`cfg:product_ratio`) weaves a product into the copy with a UTM-tagged link, weighted by product priority. Genuine questions in the comments get a natural product mention (name only, never a link). Per-product performance: `GET /api/products` on pulse.

## Live

**Studio:** https://ce-studio.3ainewzealand.workers.dev/

| Tab | What you do |
|---|---|
| Overview | Scoreboard + what the loop currently believes |
| Copy queue | One-tap copy captions → paste into Facebook → “I posted this” |
| Campaigns | Shape brief / tone / CTA for the next batch |
| Products | Your catalogue — what Jimmy James mode markets, with per-product stats |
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

- **Jimmy James mode** — one switch: post to your page as you, auto-reply to keep engagement up, and market your products (see above).
- **Product marketing engine** — products table + priority-weighted rotation into forge drafts, automatic UTM attribution links, product-aware replies, and `GET /api/products` performance reporting.
- **Analytics API** — machine-readable JSON on the pulse worker: `GET /api/summary`, `/api/leaderboard`, `/api/funnel`, `/api/products`, `/api/spend`.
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
