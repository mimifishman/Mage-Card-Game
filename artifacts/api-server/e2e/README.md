# End-to-end scripts (local only)

Multi-player scripts that drive the real API server over HTTP and WebSocket
as several players at once. Clerk is swapped for a stub (`clerk-stub.mjs`) in
a separate build (`dist/`, git-ignored), so a test player is just a name sent
in the `x-test-user` header or the `bearer-<name>` socket protocol. The stub
is never part of the real server build.

Timers (turn clock, reconnect grace, rematch window, open-table expiry) are
shortened through environment variables so a run takes a minute or two.

```bash
# one-time: a local Postgres with the schema
DATABASE_URL=postgres://postgres:pg@localhost:5432/mage pnpm --filter db push-force

# all scripts, or one by name
DATABASE_URL=postgres://postgres:pg@localhost:5432/mage pnpm --filter @workspace/api-server e2e
node e2e/run-all.mjs turn-clock
```

Set `E2E_SHOW_LOG=1` to print the server log when a check fails.

## App UI tours (web build, several simulated players)

`artifacts/mobile/e2e/ui/run.sh` builds the Expo app for web with Clerk swapped
for a stub (`E2E_CLERK_STUB=1`, sign in as anyone with `?u=<name>`), starts the
e2e API server plus `e2e/web-proxy.mjs` (HTTPS on localhost:8443, since the app
always talks https/wss), and drives each player in its own Playwright browser:

- `quick-play-clock.cjs`: pairing, clock countdown, disconnect notice and
  reconnect, missed-turn warning, timeout forfeit with no winner.
- `open-tables.cjs`: host a 3-seat table, it appears live in another player's
  list, sit down, stand up, full table starts by itself.
- `rematch.cjs`: accept (both go straight into the new match) and decline.

Screenshots go to `artifacts/mobile/e2e/ui/shots/`. Needs Playwright with a
Chromium where `node` can find it, and the same local Postgres as above.
