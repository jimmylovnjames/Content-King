# SECRETS

All secrets are set with `wrangler secret put <NAME> --config workers/<worker>/wrangler.jsonc`.
Nothing is read from code or config files. With `MOCK=1` **zero secrets are required** — every
external call is stubbed and the whole loop runs green.

| Secret | Workers | Where to get it | What breaks without it |
|---|---|---|---|
| `OPENAI_API_KEY` | forge, engage | platform.openai.com → API keys | forge throws on real runs; engage can't draft replies (MOCK unaffected) |
| `FB_PAGE_ID` | dispatch, pulse, harvest, engage | Your Facebook Page → About → Page ID (or Graph Explorer `me/accounts`) | Facebook publishing, metrics, engager collection and auto-replies all fail |
| `FB_PAGE_ACCESS_TOKEN` | dispatch, pulse, harvest, engage | developers.facebook.com → your app → Graph API Explorer → Page token with `pages_manage_posts`, `pages_read_engagement`, `pages_manage_engagement`. Exchange for a long-lived token | Same as above. Tokens expire — see RUNBOOK for rotation |
| `TIKTOK_ACCESS_TOKEN` | dispatch, pulse | developers.tiktok.com → your app → OAuth with `video.publish` (Content Posting API) | TikTok publishing and metrics fail |
| `NTFY_TOPIC` | all | Pick a private topic name at ntfy.sh (subscribe in the ntfy app) | You get no failure/budget/lead notifications; pipeline still runs |
| `REVIEW_TOKEN` | dispatch, engage | Generate yourself: `openssl rand -hex 24` | `/review`, `/approve`, `/reject` return 403 on both workers (except in MOCK), so nothing can be approved |
| `ENRICH_API_KEY` | harvest | Your chosen B2B enrichment vendor (Apollo/Clearbit-style) | Paid enrichment tier is skipped; leads keep whatever confidence the free tiers reached |
| `OUTBOUND_WEBHOOK_URL` | harvest | Your CRM / outreach tool inbound webhook | Qualified leads are logged + notified but not pushed anywhere |
| `STUDIO_TOKEN` | studio | Generate yourself: `openssl rand -hex 24` | Studio write APIs + local-LLM sync are unprotected in real mode (studio falls back to `REVIEW_TOKEN`, then MOCK-only) |
| `ALERT_WEBHOOK_URL` | all | Slack / Discord incoming webhook URL, or any endpoint that accepts a JSON POST | Alerts still go to ntfy; the extra Slack/Discord/webhook channel is simply skipped |

> **Copy-paste deploy needs almost nothing.** With `COPY_PASTE_MODE=1` (default) no post is API-published, so **none of the Facebook/TikTok tokens are required** — deploy needs only Cloudflare access and (recommended) `STUDIO_TOKEN`. Each worker exposes `GET /preflight` to confirm exactly what's missing before you flip API mode on. `OPENAI_API_KEY` is still needed for `forge` to draft copy in real (non-MOCK) mode.

> **Autonomous replies require the Facebook page secrets too.** `cfg:auto_engage=on` lets
> `engage` answer comments through the Graph API while your posts stay copy-paste, so
> `FB_PAGE_ID` and `FB_PAGE_ACCESS_TOKEN` become required for that worker even though
> `COPY_PASTE_MODE=1`. `MEDIA_PUBLIC_BASE` is not needed — replies carry no media.
> `GET /preflight` on the engage worker reports exactly this.

> **Jimmy James mode requires the Facebook page secrets.** `cfg:jimmy_james=on` force-disables
> copy-paste and publishes to the page as Jimmy, so `FB_PAGE_ID`, `FB_PAGE_ACCESS_TOKEN` and
> `MEDIA_PUBLIC_BASE` become required — preflight flags them while the mode is on. Note the
> Graph API posts **as a Page you admin** (that's the "personal page" people see); posting to a
> personal *profile* is not something Meta's API allows for standard apps.

## Platform approval tiers — read before going live

- **TikTok Content Posting API requires an app audit.** Until TikTok approves your app,
  all API-published posts are forced to `SELF_ONLY` (private) visibility regardless of the
  `privacy_level` we send. Apply for the audit in the developer portal. There is **no**
  official API for listing who commented on your videos (outside the academic Research API),
  so TikTok engager harvesting is intentionally not implemented — we don't scrape.
- **Facebook works in dev mode for pages you admin.** `pages_manage_posts` on your own page
  needs no review while your app is in dev mode with you as admin. App Review is only needed
  if other people's pages will be managed. Comment replies (the engage worker) use the same
  page token — add `pages_manage_engagement` to its scopes.
- **TikTok comment replies are not possible for standard developer apps** — comment
  management lives in TikTok's gated Business/Research API tiers. The engage worker skips
  TikTok in real mode (works in MOCK); no scraping workaround is or will be used.
- Facebook does not expose **saves**; TikTok's Display API does not expose **saves** or
  **watch-through**. The engagement score weights handle missing fields gracefully (they
  contribute 0).

## Non-secret configuration (vars in each `wrangler.jsonc`)

| Var | Meaning |
|---|---|
| `MOCK` | `1` = stub all external calls (LLM, platforms, enrichment) |
| `DAILY_BUDGET_USD` | Daily spend ceiling. Pipeline hard-stops + notifies at 80% |
| `PLATFORMS` | Comma list of active platforms (`facebook,tiktok`) |
| `LLM_MODEL` | Chat model for forge (default `gpt-4o-mini`) |
| `MEDIA_PUBLIC_BASE` | Public URL of the R2 media bucket (custom domain) — platforms pull media from here |
| `COPY_PASTE_MODE` | `1` (default) = studio copy-paste, never API-publish; `0` = enable API publishing |
| `JIMMY_JAMES_MODE` | `1` = Jimmy James mode on by default (KV `cfg:jimmy_james` overrides either way) |
| `AUTO_ENGAGE` | `1` = engage API-sends replies by itself, even under copy-paste (KV `cfg:auto_engage` overrides either way) |
