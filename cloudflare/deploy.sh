#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
python3 cloudflare/prepare.py
node --check cloudflare/routes.mjs
node --check cloudflare/worker.mjs
LOG=$(mktemp)
trap 'rm -f "$LOG"' EXIT
# No paid plan upgrade or external hosting registration is performed.
npx --yes wrangler@4 deploy --config wrangler.jsonc 2>&1 | tee "$LOG"
URL=$(grep -Eo 'https://aurevia-corporate\.[a-zA-Z0-9-]+\.workers\.dev' "$LOG" | tail -n 1 || true)
if [ -z "$URL" ]; then
  printf '\nDeploy command completed. Check the actual URL in the Wrangler output.\nRun: node cloudflare/smoke.mjs https://YOUR-ACTUAL-URL\n'
  exit 0
fi
printf '\nPublic URL: %s\n' "$URL"
node cloudflare/smoke.mjs "$URL"
printf '\nAUREVIA public smoke test passed: %s\n' "$URL"
printf 'Engineering: %s/engineering.html\nOperations: %s/operations.html\n' "$URL" "$URL"
