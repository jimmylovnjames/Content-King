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

## Dev

```bash
npm install
npm test
npm run deploy:all
```

See `docs/RUNBOOK.md` and `SECRETS.md`. Facebook API tokens are optional while copy-paste mode is on.
