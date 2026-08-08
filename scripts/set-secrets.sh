#!/usr/bin/env bash
# Push secrets from the current environment into each worker that needs them
# (see SECRETS.md). Only sets a secret when its env var is non-empty, and only
# for the workers that actually use it — so copy-paste-mode deploys can set just
# STUDIO_TOKEN and skip every platform token.
#
#   OPENAI_API_KEY=... STUDIO_TOKEN=... ./scripts/set-secrets.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

# secret name -> space-separated list of workers that read it
declare -A TARGETS=(
  [OPENAI_API_KEY]="forge engage"
  [FB_PAGE_ID]="dispatch pulse harvest engage"
  [FB_PAGE_ACCESS_TOKEN]="dispatch pulse harvest engage"
  [TIKTOK_ACCESS_TOKEN]="dispatch pulse"
  [NTFY_TOPIC]="scout forge render dispatch pulse harvest engage studio"
  [ALERT_WEBHOOK_URL]="scout forge render dispatch pulse harvest engage studio"
  [REVIEW_TOKEN]="dispatch engage pulse"
  [STUDIO_TOKEN]="studio"
  [ENRICH_API_KEY]="harvest"
  [OUTBOUND_WEBHOOK_URL]="harvest"
)

set_one() {
  local name="$1" worker="$2"
  echo "  -> $worker.$name"
  printf '%s' "${!name}" | npx wrangler secret put "$name" --config "workers/$worker/wrangler.jsonc" >/dev/null
}

for name in "${!TARGETS[@]}"; do
  val="${!name:-}"
  [[ -n "$val" ]] || { echo "skip $name (unset)"; continue; }
  echo "$name:"
  for w in ${TARGETS[$name]}; do set_one "$name" "$w"; done
done

echo "done. Verify with: npx wrangler secret list --config workers/<worker>/wrangler.jsonc"
