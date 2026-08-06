#!/usr/bin/env bash
# Provision Cloudflare resources + deploy content-engine (Facebook-only MOCK).
# Requires: CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID in the environment.
set -euo pipefail

: "${CLOUDFLARE_API_TOKEN:?missing CLOUDFLARE_API_TOKEN}"
: "${CLOUDFLARE_ACCOUNT_ID:?missing CLOUDFLARE_ACCOUNT_ID}"
export CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
STATE="$ROOT/.deploy-state"
mkdir -p "$STATE"

echo "== whoami =="
npx wrangler whoami

# ---------- create resources (idempotent-ish: reuse saved ids) ----------
if [[ ! -f "$STATE/d1.id" ]]; then
  echo "== create D1 =="
  OUT=$(npx wrangler d1 create content_engine 2>&1 | tee /dev/stderr) || true
  # Prefer database_id from fresh create; fall back to listing existing.
  ID=$(echo "$OUT" | grep -oE 'database_id\s*=\s*"[^"]+"' | head -1 | sed 's/.*"\([^"]*\)".*/\1/') || true
  if [[ -z "${ID:-}" ]]; then
    ID=$(echo "$OUT" | grep -oiE '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' | head -1) || true
  fi
  if [[ -z "${ID:-}" ]]; then
    echo "D1 may already exist — listing..."
    LIST=$(npx wrangler d1 list 2>&1)
    echo "$LIST"
    ID=$(echo "$LIST" | python3 -c "
import sys,re
text=sys.stdin.read()
# try to find content_engine row uuid
for line in text.splitlines():
  if 'content_engine' in line:
    m=re.search(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', line)
    if m: print(m.group(0)); break
")
  fi
  [[ -n "${ID:-}" ]] || { echo "FATAL: could not resolve D1 id"; exit 1; }
  echo "$ID" > "$STATE/d1.id"
fi
D1_ID=$(cat "$STATE/d1.id")
echo "D1_ID=$D1_ID"

if [[ ! -f "$STATE/kv.id" ]]; then
  echo "== create KV =="
  OUT=$(npx wrangler kv namespace create CONFIG 2>&1 | tee /dev/stderr) || true
  ID=$(echo "$OUT" | grep -oiE 'id\s*=\s*"[^"]+"' | head -1 | sed 's/.*"\([^"]*\)".*/\1/') || true
  if [[ -z "${ID:-}" ]]; then
    ID=$(echo "$OUT" | grep -oiE '[0-9a-f]{32}' | head -1) || true
  fi
  if [[ -z "${ID:-}" ]]; then
    LIST=$(npx wrangler kv namespace list 2>&1)
    echo "$LIST"
    ID=$(echo "$LIST" | python3 -c "
import sys,json,re
text=sys.stdin.read()
try:
  data=json.loads(text)
  for ns in data:
    if ns.get('title')=='CONFIG' or ns.get('title','').endswith('CONFIG'):
      print(ns['id']); break
except Exception:
  for line in text.splitlines():
    if 'CONFIG' in line:
      m=re.search(r'[0-9a-f]{32}', line)
      if m: print(m.group(0)); break
")
  fi
  [[ -n "${ID:-}" ]] || { echo "FATAL: could not resolve KV id"; exit 1; }
  echo "$ID" > "$STATE/kv.id"
fi
KV_ID=$(cat "$STATE/kv.id")
echo "KV_ID=$KV_ID"

echo "== create R2 bucket (ok if exists) =="
npx wrangler r2 bucket create content-engine-media 2>&1 || true

echo "== create queues (ok if exist) =="
for q in ce-ideate ce-render ce-schedule ce-outbound ce-dlq; do
  npx wrangler queues create "$q" 2>&1 || true
done

# ---------- patch wrangler configs with real ids ----------
echo "== patch wrangler.jsonc ids =="
python3 - <<PY
from pathlib import Path
d1="$D1_ID"; kv="$KV_ID"
for p in Path("workers").glob("*/wrangler.jsonc"):
    t = p.read_text()
    t = t.replace("REPLACE_WITH_D1_ID", d1).replace("REPLACE_WITH_KV_ID", kv)
    p.write_text(t)
    print("patched", p)
PY

# ---------- migrate + seed ----------
echo "== apply migrations =="
npx wrangler d1 migrations apply content_engine --remote --config workers/scout/wrangler.jsonc
echo "== seed =="
npx wrangler d1 execute content_engine --remote --file seed/seed.sql --config workers/scout/wrangler.jsonc

# ---------- deploy in dependency order ----------
# dispatch first (hosts RateGovernorDO), then engage (cross-script binds it), then the rest
ORDER=(dispatch engage scout forge render pulse harvest)
for w in "${ORDER[@]}"; do
  echo "== deploy $w =="
  (cd "workers/$w" && npx wrangler deploy)
done

echo
echo "DONE. Workers:"
npx wrangler deployments list --name ce-scout 2>&1 | head -5 || true
echo
echo "Kick scout:  curl -X POST https://ce-scout.<subdomain>.workers.dev/run"
echo "Dashboard:   https://ce-pulse.<subdomain>.workers.dev/dashboard"
echo "Health:      curl https://ce-scout.<subdomain>.workers.dev/health"
