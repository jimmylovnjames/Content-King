#!/usr/bin/env bash
# Deployment readiness gate. Bundles every worker (wrangler deploy --dry-run,
# no account writes) so a broken build fails fast, then — if BASE_URL is set —
# hits each worker's live /preflight endpoint and fails on any not "ready".
#
#   ./scripts/preflight.sh                       # local: dry-run bundle every worker
#   BASE_SUFFIX=.<subdomain>.workers.dev ./scripts/preflight.sh   # + live /preflight
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

WORKERS=(scout forge render dispatch pulse harvest engage studio)

echo "== bundle check (wrangler deploy --dry-run) =="
for w in "${WORKERS[@]}"; do
  echo "--- $w ---"
  (cd "workers/$w" && npx wrangler deploy --dry-run --outdir "/tmp/ce-dryrun/$w" >/dev/null)
  echo "ok: $w bundles"
done

if [[ -n "${BASE_SUFFIX:-}" ]]; then
  echo "== live /preflight (ce-<worker>${BASE_SUFFIX}) =="
  fail=0
  for w in "${WORKERS[@]}"; do
    url="https://ce-${w}${BASE_SUFFIX}/preflight"
    body="$(curl -fsS "$url" || echo '{"ready":false,"error":"unreachable"}')"
    ready="$(printf '%s' "$body" | python3 -c 'import sys,json;print(json.load(sys.stdin).get("ready"))' 2>/dev/null || echo False)"
    echo "$w: ready=$ready"
    [[ "$ready" == "True" ]] || fail=1
  done
  [[ "$fail" == 0 ]] || { echo "PREFLIGHT FAILED — one or more workers not ready"; exit 1; }
fi

echo "preflight OK"
