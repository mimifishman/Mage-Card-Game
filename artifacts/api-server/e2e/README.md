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
