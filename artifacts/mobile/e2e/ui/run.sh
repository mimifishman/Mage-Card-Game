#!/usr/bin/env bash
# Builds the web app with the Clerk stub, starts the e2e API server and the
# HTTPS proxy, then drives each UI tour with Playwright. Screenshots land in
# e2e/ui/shots (git-ignored). Needs a local Postgres (see api-server/e2e/README.md).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
mobile="$here/../.."
api="$mobile/../api-server"
web="${WEB_DIR:-/tmp/mage-web}"
export DATABASE_URL="${DATABASE_URL:-postgres://postgres:pg@localhost:5432/mage}"

(cd "$mobile" && rm -rf "$web" && E2E_CLERK_STUB=1 EXPO_PUBLIC_DOMAIN=localhost:8443 \
  EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_test_stub npx expo export --platform web --output-dir "$web" >/dev/null)
(cd "$api" && node e2e/build-e2e-server.mjs)
PORT=8099 TURN_CLOCK_MS=20000 DISCONNECT_GRACE_MS=30000 REMATCH_WINDOW_MS=30000 \
  node "$api/e2e/dist/index.mjs" >/tmp/mage-ui-api.log 2>&1 &
api_pid=$!
node "$api/e2e/web-proxy.mjs" "$web" 8443 8099 >/tmp/mage-ui-proxy.log 2>&1 &
proxy_pid=$!
trap 'kill $api_pid $proxy_pid 2>/dev/null || true' EXIT
sleep 3

status=0
for tour in quick-play-clock open-tables rematch; do
  echo "== $tour"
  node "$here/$tour.cjs" || status=1
done
exit $status
