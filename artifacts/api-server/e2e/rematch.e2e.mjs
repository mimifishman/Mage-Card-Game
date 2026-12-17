// Phase 1c end-to-end: stranger rematch needs everyone to accept in time.
// Run: node e2e/build-e2e-server.mjs && node e2e/rematch.e2e.mjs
import {
  startServer,
  players,
  quickMatch,
  friendMatch,
  startMatch,
  matchRow,
  check,
  sleep,
  db,
  runScenarios,
} from "./lib.mjs";

const WINDOW = 2000;
await startServer({ REMATCH_WINDOW_MS: String(WINDOW), TURN_CLOCK_MS: "60000" });

/** Ends a started match as a normal win (a full game is out of scope here). */
async function finishWithWinner(matchId, winnerId) {
  await db.query("update matches set status = 'finished', winner_user_id = $2, end_reason = 'win', finished_at = now() where id = $1", [
    matchId,
    winnerId,
  ]);
  await db.query(
    "update match_players set result = case when user_id = $2 then 'win'::match_result else 'loss'::match_result end where match_id = $1 and result is null",
    [matchId, winnerId],
  );
}

async function playerCount(matchId) {
  const { rows } = await db.query("select count(*)::int as n from match_players where match_id = $1", [matchId]);
  return rows[0].n;
}

await runScenarios("Phase 1c: stranger rematch", [
  [
    "Both accept in time: the rematch starts at once, no waiting room",
    async () => {
      const [a, b] = await players("RmA", "RmB");
      const mid = await quickMatch(a, b);
      await finishWithWinner(mid, a.id);
      const wa = await a.joinMatch(mid);
      const wb = await b.joinMatch(mid);

      const r1 = await a.api("POST", `/matches/${mid}/rematch`);
      check(r1.status === 200 && r1.body.offer.status === "pending" && !r1.body.matchId, "first press opens a pending offer", r1.body);
      check(r1.body.offer.remainingMs > WINDOW - 500, "offer shows the full window");
      const offer = await wb.waitFor((f) => f.type === "rematch_offer", 2000, "rematch_offer");
      check(offer.fromUserId === a.id && offer.offer.acceptedUserIds.includes(a.id), "B is told A wants a rematch");
      const g = await b.api("GET", `/matches/${mid}/rematch-offer`);
      check(g.body.offer?.status === "pending", "GET shows the pending offer (for a reopened screen)");

      const r2 = await b.api("POST", `/matches/${mid}/rematch`);
      check(r2.status === 200 && r2.body.offer.status === "accepted" && !!r2.body.matchId, "second accept starts the rematch", r2.body);
      const newId = r2.body.matchId;
      const ra = await wa.waitFor((f) => f.type === "rematch", 2000, "rematch (A)");
      const rb = await wb.waitFor((f) => f.type === "rematch", 2000, "rematch (B)");
      check(ra.matchId === newId && rb.matchId === newId && ra.started === true, "both told the same new match, already started");
      const row = await matchRow(newId);
      check(row.status === "in_progress" && row.visibility === "quick", "new match is in progress and still Quick Play", row);
      check((await playerCount(newId)) === 2, "both players are in it");
      const s = await a.state(newId);
      check(!!s?.turnClock, "the rematch has a turn clock");
      const again = await a.api("POST", `/matches/${mid}/rematch`);
      check(again.body.matchId === newId, "a repeat press returns the same rematch");
      await a.api("POST", `/matches/${newId}/abandon`);
      await a.closeAll();
      await b.closeAll();
    },
  ],
  [
    "Only one accepts: the offer runs out and both are told",
    async () => {
      const [a, b] = await players("ExA", "ExB");
      const mid = await quickMatch(a, b);
      await finishWithWinner(mid, b.id);
      const wa = await a.joinMatch(mid);
      const wb = await b.joinMatch(mid);
      await a.api("POST", `/matches/${mid}/rematch`);
      const ea = await wa.waitFor((f) => f.type === "rematch_expired", WINDOW + 2000, "rematch_expired (A)");
      await wb.waitFor((f) => f.type === "rematch_expired", 1000, "rematch_expired (B)");
      check(ea.offer.status === "expired", "offer expired after the window");
      const late = await b.api("POST", `/matches/${mid}/rematch`);
      check(late.status === 409, "a late accept is refused", late.body);
      const { rows } = await db.query(
        "select count(*)::int as n from matches m join match_players mp on mp.match_id = m.id where mp.user_id = $1 and m.status <> 'finished'",
        [a.id],
      );
      check(rows[0].n === 0, "no new match was made");
      await a.closeAll();
      await b.closeAll();
    },
  ],
  [
    "A decline ends it straight away",
    async () => {
      const [a, b] = await players("DeA", "DeB");
      const mid = await quickMatch(a, b);
      await finishWithWinner(mid, a.id);
      const wa = await a.joinMatch(mid);
      await b.joinMatch(mid);
      await a.api("POST", `/matches/${mid}/rematch`);
      const d = await b.api("POST", `/matches/${mid}/rematch/decline`);
      check(d.body.offer?.status === "declined", "decline accepted");
      const f = await wa.waitFor((x) => x.type === "rematch_declined", 1000, "rematch_declined");
      check(f.userId === b.id, "A is told B declined");
      check((await a.api("POST", `/matches/${mid}/rematch`)).status === 409, "pressing again is refused");
      await a.closeAll();
      await b.closeAll();
    },
  ],
  [
    "No rematch after a 1v1 forfeit (only one player left)",
    async () => {
      const [a, b] = await players("FfA", "FfB");
      const mid = await quickMatch(a, b);
      await b.api("POST", `/matches/${mid}/abandon`);
      const r = await a.api("POST", `/matches/${mid}/rematch`);
      check(r.status === 409, "rematch refused", r.body);
    },
  ],
  [
    "Friend matches keep the old rematch (shared waiting room)",
    async () => {
      const [a, b] = await players("FrA", "FrB");
      const mid = await friendMatch(a, b);
      await startMatch(a, mid);
      await finishWithWinner(mid, a.id);
      const r1 = await a.api("POST", `/matches/${mid}/rematch`);
      const r2 = await b.api("POST", `/matches/${mid}/rematch`);
      check(r1.body.matchId && r1.body.matchId === r2.body.matchId, "both presses get the same room", [r1.body, r2.body]);
      check((await matchRow(r1.body.matchId)).status === "waiting", "friend rematch waits for the host to start");
      await a.api("POST", `/matches/${r1.body.matchId}/abandon`);
    },
  ],
  [
    "3 players, one forfeited: the other two can rematch without them",
    async () => {
      const [a, b, c] = await players("TrA", "TrB", "TrC");
      const mid = await friendMatch(a, b, c);
      await db.query("update matches set visibility = 'open' where id = $1", [mid]);
      await startMatch(a, mid);
      await db.query("update match_players set result = 'forfeit' where match_id = $1 and user_id = $2", [mid, c.id]);
      await finishWithWinner(mid, a.id);
      const rc = await c.api("POST", `/matches/${mid}/rematch`);
      check(rc.status === 409, "the forfeiter can't join the rematch", rc.body);
      await a.api("POST", `/matches/${mid}/rematch`);
      const rb = await b.api("POST", `/matches/${mid}/rematch`);
      check(rb.body.offer?.status === "accepted", "A and B accepting is enough", rb.body);
      const newId = rb.body.matchId;
      check((await playerCount(newId)) === 2, "rematch has just A and B");
      check((await matchRow(newId)).visibility === "open", "rematch keeps the open visibility");
      await a.api("POST", `/matches/${newId}/abandon`);
    },
  ],
  [
    "Rematch window races: both press at the same moment",
    async () => {
      const [a, b] = await players("RcA", "RcB");
      const mid = await quickMatch(a, b);
      await finishWithWinner(mid, a.id);
      const [r1, r2] = await Promise.all([
        a.api("POST", `/matches/${mid}/rematch`),
        b.api("POST", `/matches/${mid}/rematch`),
      ]);
      const ids = [r1.body.matchId, r2.body.matchId].filter(Boolean);
      check(ids.length >= 1 && new Set(ids).size === 1, "exactly one rematch made", [r1.body, r2.body]);
      const { rows } = await db.query(
        "select count(*)::int as n from matches m join match_players mp on mp.match_id = m.id where mp.user_id = $1 and m.status = 'in_progress'",
        [a.id],
      );
      check(rows[0].n === 1, "A is in exactly one live match");
      await sleep(50);
      await a.api("POST", `/matches/${ids[0]}/abandon`);
    },
  ],
]);
