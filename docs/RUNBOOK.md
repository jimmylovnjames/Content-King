# RUNBOOK

## Architecture recap

```
scout → forge → render → dispatch
                         └─ COPY_PASTE_MODE=1 (default): Studio Copy queue (no API publish)
                         └─ COPY_PASTE_MODE=0: RateGovernorDO + platform API publish

ce-studio  = Jimmy's dashboard (copy queue, campaigns, replies, analytics)
local/     = tiny Ollama model suggests comment replies → studio inbox
pulse / harvest / engage still learn, score leads, and draft reply suggestions
```

One D1 database (`content_engine`), one KV namespace (`CONFIG`), one R2 bucket
(`content-engine-media`), queues + DLQ. Workers under `workers/*` each deploy with `wrangler deploy`.

## First-time provisioning

```bash
npm install

# 1. Create resources (once)
npx wrangler d1 create content_engine
npx wrangler kv namespace create CONFIG
npx wrangler r2 bucket create content-engine-media
for q in ce-ideate ce-render ce-schedule ce-outbound ce-dlq; do npx wrangler queues create $q; done

# 2. Paste the D1 database_id and KV id into every workers/*/wrangler.jsonc
#    (replace REPLACE_WITH_D1_ID / REPLACE_WITH_KV_ID)

# 3. Migrate + seed
npx wrangler d1 migrations apply content_engine --remote --config workers/scout/wrangler.jsonc
npx wrangler d1 execute content_engine --remote --file seed/seed.sql --config workers/scout/wrangler.jsonc

# 4. Secrets (see SECRETS.md) — repeat per worker that needs each secret
npx wrangler secret put OPENAI_API_KEY --config workers/forge/wrangler.jsonc
# ...

# 5. Make the R2 bucket publicly readable via a custom domain and set
#    MEDIA_PUBLIC_BASE in workers/dispatch/wrangler.jsonc (platforms PULL media from URL).

# 6. Deploy (build order 1→6)
npm run deploy:all
```

## Local / offline (MOCK mode)

```bash
npm test                 # full mock loop: scout → … → leads, idempotency, DO budget tests
npm run db:migrate:local && npm run db:seed:local
cd workers/scout && MOCK=1 npx wrangler dev   # then: curl -X POST localhost:8787/run
```

Set `"MOCK": "1"` in a worker's vars to stub every external call. The acceptance test
(`test/e2e.spec.ts`) drives one signal end-to-end and asserts row counts in every table.

## Jimmy James mode (autopilot as Jimmy)

One switch that runs the engine as Jimmy on his own Facebook page. Flip it from the
studio Overview (**Turn Jimmy James mode on**) or:

```bash
wrangler kv key put --binding CONFIG "cfg:jimmy_james" "on"
```

What changes while it's on:

- **Copy-paste is force-disabled** — dispatch API-publishes to the page as Jimmy, so
  `FB_PAGE_ID` + `FB_PAGE_ACCESS_TOKEN` (and `MEDIA_PUBLIC_BASE`) must be set. `GET /preflight`
  reports `jimmyJames: true` and lists anything missing.
- **Engagement runs itself** — engage auto-sends replies to comments; pulse keeps snapshotting
  metrics. Review gates (`cfg:review_mode:*`, `cfg:reply_mode:*`) are still honoured, so
  Sentinel auto-protect can slam the brakes without leaving the mode.
- **Products get marketed** — add the catalogue on the studio **Products** tab. About one in
  three drafts (`cfg:product_ratio`) weaves a product into the body with a UTM-tagged link
  (`utm_source=<platform>&utm_medium=jimmy_james&utm_campaign=<campaign>&utm_content=<draft>`),
  rotation weighted by product priority. Comment replies mention the post's product by name on
  genuine questions only — never a link, never on spam/hostile/appreciation.
- **Attribution** — every product draft/post carries `product_id`; per-product performance at
  `GET /api/products` on pulse and on the studio Products tab.

Turn it off the same way (`"off"`), or hit the kill-switch (`cfg:paused=on`) in an incident —
pause always wins.

## Day-to-day operation

- **Autonomous mode (default):** posts and replies publish automatically with no approval.
  The review UIs still exist as opt-ins — enable per platform with
  `wrangler kv key put --binding CONFIG "cfg:review_mode:facebook" "on"` (posts) or
  `cfg:reply_mode:facebook = "on"` (replies), then use
  `https://<dispatch>/review?token=<REVIEW_TOKEN>` / `https://<engage>/review?token=...`.
- **Auto-replies** answer every comment (including spam/hostile — enable `cfg:reply_filter = "on"`
  to skip those). Our own comments are never replied to (self-loop guard). One reply per
  comment max. Real-mode replies are **Facebook-only** — TikTok exposes no comment API to
  standard apps.
- **Autonomous replies without handing over publishing.** Replies are on their own switch,
  so you can keep pasting posts yourself while comments get answered automatically:

  ```bash
  wrangler kv key put --binding CONFIG "cfg:auto_engage" "on"
  ```

  Or from the studio Overview → *Auto-reply to comments*. This needs the Facebook page
  secrets (engage calls the Graph API to send) — `GET /preflight` on the engage worker
  fails with `FB_PAGE_ID` / `FB_PAGE_ACCESS_TOKEN` in `missing` until they are set, and
  the worker must be running with `MOCK=0`. `cfg:auto_engage=off` stops replies alone
  without unwinding Jimmy James mode; `cfg:paused=on` still stops everything.
- **Dashboard:** `https://<pulse>/dashboard` — last 20 posts + scores, arm beliefs, lead
  counts, spend today.
- **Health:** every worker serves `/health` → `{ok, version, ts}`.
- **Logs:** structured JSON, one line per event (`{lvl, stage, entity_id, ms, err}`) —
  Workers Observability is enabled in every config; filter by `stage`.

## Tuning knobs (KV — no redeploy)

| Key | Default | Meaning |
|---|---|---|
| `cfg:weights` | `{"saves":4,"shares":4,"comments":2,"likes":1,"watch":2}` | engagement score weights |
| `cfg:velocity_floor` | `0` (everything flows) | min velocity for a signal to enter the pipeline |
| `cfg:review_mode:<platform>` | `off` (autonomous) | opt-in human gate on posts |
| `cfg:rate:<platform>` | fb `10/h 48/day 5m`, tt `6/h 24/day 10m` | RateGovernorDO budgets |
| `cfg:reply_mode:<platform>` | `off` (autonomous) | opt-in human gate on auto-replies |
| `cfg:reply_filter` | `off` (reply to everything) | opt-in skip of spam/hostile comments |
| `cfg:reply_rate:<platform>` | fb `60/h 500/day 10s`, tt `30/h 200/day 20s` | reply budgets (DO instance `<platform>:main:replies`) |
| `cfg:copy_paste` | (falls back to `COPY_PASTE_MODE` var, default on) | `on` = studio copy-paste, `off` = API publish |
| `cfg:auto_engage` | follows the publish path (`off` under copy-paste) | **autonomous replies**: `on` = engage API-sends replies by itself even while posts stay copy-paste; `off` = kill-switch for replies alone (beats Jimmy James mode) |
| `cfg:jimmy_james` | `off` (falls back to `JIMMY_JAMES_MODE` var) | **Jimmy James mode**: `on` = post to Jimmy's page as him via the API (copy-paste force-off), auto-send replies, market products |
| `cfg:product_pitch` | follows `cfg:jimmy_james` | explicit override: `on`/`off` product marketing in forge, independent of Jimmy mode |
| `cfg:product_ratio` | `0.34` | share of drafts that market a product (0..1) |
| `cfg:paused` | `off` | **kill-switch**: `on` halts forge/render/dispatch/engage/harvest immediately |
| `cfg:echo` | `on` | Echo follow-up flywheel (winning posts spawn a follow-up signal) |
| `cfg:echo_threshold` | `0.8` | min 24h engagement score for a post to echo |
| `cfg:echo_cap` | `5` | max echoes per UTC day |
| `cfg:sentinel` | `on` | Sentinel shadowban/anomaly detector |
| `cfg:sentinel_factor` | `0.4` | flag when 24h engagement < factor × platform baseline |
| `cfg:sentinel_min` | `5` | min baseline samples before Sentinel trusts the baseline |
| `cfg:sentinel_autoprotect` | `off` | `on` = auto-enable `cfg:review_mode:<platform>` on an anomaly |
| `cfg:digest_force` | `off` | `on` = send the weekly digest on the next pulse cron regardless of weekday |

## Deployment readiness

- `GET /preflight` on any worker returns `{ ready, mock, copyPaste, checks[], missing[] }` — presence of required config/secrets, never the values. In copy-paste mode (default) no platform token is required.
- `./scripts/preflight.sh` bundles every worker with `wrangler deploy --dry-run`; set `BASE_SUFFIX=.<subdomain>.workers.dev` to also assert every live `/preflight` is ready.
- `./scripts/set-secrets.sh` reads secrets from the environment and pushes each only to the workers that use it (see `SECRETS.md`).

## Analytics & alerts

- Pulse JSON API: `GET /api/summary`, `/api/leaderboard`, `/api/funnel`, `/api/products`, `/api/spend`.
- `POST /digest?token=<REVIEW_TOKEN>` on pulse sends the weekly recap on demand.
- Set `ALERT_WEBHOOK_URL` (Slack/Discord/generic) to fan alerts out beyond ntfy.

## Budget

`DAILY_BUDGET_USD` (var, default $10). Every LLM/media/enrichment call adds to a KV daily
counter; at **80%** the spending stages stop and you get an ntfy push. Resets at UTC midnight.
Queue messages held during a stop are retried automatically an hour later.

## Failure & recovery

- **Post failures:** exponential backoff (5/10/20 min), max 3 attempts, then `status=failed`
  + ntfy with the raw error. Ambiguous failures (5xx/timeout) query the platform for an
  existing post **before** any retry — no double-posting.
- **Worker killed mid-run:** queues redeliver; every consumer is idempotent (deterministic
  ids + `INSERT OR IGNORE` / guarded `UPDATE`s), so replays create zero duplicate rows.
- **Poison messages:** after 5 queue retries they land in `ce-dlq`. Inspect with
  `wrangler queues consumer` or the dashboard, fix, then re-send to the original queue.
- **FB token expired:** publish fails with `fb 190`. Mint a new long-lived page token and
  `wrangler secret put FB_PAGE_ACCESS_TOKEN` again (dispatch/pulse/harvest).

## Privacy (NZ Privacy Act 2020 / GDPR)

- Only business-context data from public/consented sources is stored; every lead row records
  `source` and `enriched_at`.
- Deletion requests: `POST https://<harvest>/leads/forget` with
  `{"handle":"..."}"` or `{"email":"..."}` or `{"platform":"facebook","external_uid":"..."}`
  — deletes the lead **and** the engager record.
- Anything outbound must include an unsubscribe path; the outbound webhook payload carries a
  `compliance` block reminding the downstream tool.

## Cost-at-scale flags (each one line, as promised)

- LLM drafts: 4 variants × ~$0.002/call → ~$0.01 per signal; a hot scout config (100 signals/day) ≈ $1/day.
- Paid enrichment: $0.10/lookup adds up fastest — the cascade only calls it when free tiers stall below 0.8 confidence.
- Real video rendering (when you plug a render API for TikTok video): typically $0.10–0.50/asset — biggest single cost lever, which is why v1 ships template image cards.
- D1/KV/R2/Queues at this volume are effectively free-tier; Workers paid plan ($5/mo) is required for cron + queues + DO.
