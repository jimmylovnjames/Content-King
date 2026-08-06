# LEARNING — what the loop believes and why

This document explains, in plain English, how the content loop learns. The **live** numbers
are always on the dashboard (`/dashboard` on the pulse worker, "Arm beliefs" table); this
page explains how to read them.

## The experiment design

Every accepted signal becomes **4 variants that differ along exactly one dimension**:

| Dimension | Arms |
|---|---|
| `hook_style` | question, bold_claim, stat, story |
| `format` | listicle, pov, tutorial, hot_take |
| `cta` | comment_prompt, follow, share, save |
| `posting_hour` | 07:00, 12:00, 18:00, 21:00 (UTC) |

The varied dimension rotates per signal (deterministically, so replays are idempotent).
Every other dimension is *locked* for the whole variant group to an arm chosen by
**Thompson sampling** over current beliefs — so a hook-style experiment isn't polluted by
four different CTAs.

## The outcome

Each post is snapshotted at t+1h/6h/24h/72h. The **24-hour engagement score** is the
experiment outcome: weighted `(saves + shares) > comments > likes`, normalised by
impressions, plus watch-through where the platform reports it. Weights live in KV
(`cfg:weights`) so they can be tuned without a deploy.

## How beliefs update

After each pulse cycle, `learnings` stores for every (dimension, arm):

- `n` — how many finished experiments used this arm
- `mean` — average 24h engagement score
- `stderr` — standard error of that mean (how sure we are)

Thompson sampling draws a random sample from each arm's belief distribution
(mean ± stderr) and picks the winner. Arms we know little about have wide
distributions, so they still win sometimes — that's the built-in curiosity.

## The 20% exploration floor (non-negotiable)

On top of Thompson sampling, **20% of choices are uniformly random** across arms. This is a
hard floor so the loop can never collapse onto a local maximum ("bold claims at 18:00
forever") and stays sensitive to platform algorithm changes. If an abandoned arm starts
working again, the floor guarantees we notice.

## How to read the dashboard table

- **mean ± se** with `n < 5`: an anecdote, not a belief. Ignore.
- High mean, small se, decent n: the loop's current "playbook" — these arms get most traffic.
- Two arms with overlapping error bars: the loop genuinely doesn't know yet; both keep
  getting traffic until the bars separate.

## Attribution

Every draft records `prompt_ver` and `model`. If you change the prompt in
`shared/llm.ts`, bump `PROMPT_VER` — results are then attributable to the prompt
generation that produced them, and you can compare eras in `drafts`/`experiments`.
