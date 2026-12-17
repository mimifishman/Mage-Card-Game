// Phase 2 end-to-end: open tables (Browse tables list).
// Run: node e2e/build-e2e-server.mjs && node e2e/open-lobby.e2e.mjs
import {
  startServer,
  stopServer,
  players,
  matchRow,
  check,
  sleep,
  db,
  runScenarios,
} from "./lib.mjs";

const GRACE = 1500;
const ENV = { OPEN_TABLE_GRACE_MS: String(GRACE), TURN_CLOCK_MS: "60000" };
await startServer(ENV);

async function host(p, seats) {
  const r = await p.api("POST", "/matches", { visibility: "open", seats });
  if (r.status !== 201) throw new Error(`create failed ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.match;
}
const list = async (p) => (await p.api("GET", "/matchmaking/open")).body.tables;
const inList = async (p, id) => (await list(p)).find((t) => t.matchId === id);
async function seated(matchId) {
  const { rows } = await db.query(
    "select u.display_name as name, mp.turn_order from match_players mp join users u on u.id = mp.user_id where mp.match_id = $1 order by mp.turn_order",
    [matchId],
  );
  return rows;
}

await runScenarios("Phase 2: open lobby", [
  [
    "Hosting an open table lists it live; it fills and starts on its own",
    async () => {
      const [h, g1, g2, g3, watcher] = await players("HostA", "GuestB", "GuestC", "LateD", "Watch");
      const lobby = await watcher.connect("lobby=open");
      await lobby.waitFor((f) => f.type === "open_tables", 2000, "initial open_tables");

      const m = await host(h, 3);
      check(m.visibility === "open" && m.seats === 3 && m.status === "waiting", "created as an open 3-seat table", m);
      const pushed = await lobby.waitFor((f) => f.type === "open_tables" && f.tables.some((t) => t.matchId === m.id), 2000, "table pushed to lobby");
      const t = pushed.tables.find((x) => x.matchId === m.id);
      check(t.hostName === h.name && t.seats === 3 && t.playerCount === 1, "list shows host name, seats taken and total", t);
      check(typeof t.waitingMs === "number" && t.closesInMs > 0, "list shows how long it has waited", t);

      const wh = await h.joinMatch(m.id);
      const j1 = await g1.api("POST", `/matches/${m.id}/join`);
      check(j1.status === 200 && j1.body.match.status === "waiting", "guest joins with no code", j1.body);
      const pj = await wh.waitFor((f) => f.type === "player_joined", 2000, "player_joined");
      check(pj.userId === g1.id && pj.playerCount === 2, "host's waiting room hears the join");
      await lobby.waitFor((f) => f.type === "open_tables" && f.tables.some((x) => x.matchId === m.id && x.playerCount === 2), 2000, "list shows 2/3");
      const wg1 = await g1.joinMatch(m.id);

      const j2 = await g2.api("POST", `/matches/${m.id}/join`);
      check(j2.status === 200 && j2.body.match.status === "in_progress", "the last seat starts the match", j2.body);
      const gs = await wh.waitFor((f) => f.type === "game_started", 2000, "game_started (host)");
      await wg1.waitFor((f) => f.type === "game_started", 2000, "game_started (guest)");
      check(gs.state.turnOrder.length === 3, "3 players in the started game");
      check(!!gs.state.turnClock, "open table game has the turn clock");
      await lobby.waitFor((f) => f.type === "open_tables" && !f.tables.some((x) => x.matchId === m.id), 2000, "table leaves the list");
      check(!(await inList(watcher, m.id)), "started table no longer listed");
      const late = await g3.api("POST", `/matches/${m.id}/join`);
      check(late.status === 409, "joining a started table is refused", late.body);
      await h.api("POST", `/matches/${m.id}/abandon`);
      await watcher.closeAll();
      await h.closeAll();
      await g1.closeAll();
    },
  ],
  [
    "Host can start early with 2 of 4, not alone; guests can't start",
    async () => {
      const [h, g] = await players("EarlyH", "EarlyG");
      const m = await host(h, 4);
      const alone = await h.api("POST", `/matches/${m.id}/start`);
      check(alone.status === 400, "can't start alone", alone.body);
      await g.api("POST", `/matches/${m.id}/join`);
      const byGuest = await g.api("POST", `/matches/${m.id}/start`);
      check(byGuest.status === 403, "a guest can't start", byGuest.body);
      const ok = await h.api("POST", `/matches/${m.id}/start`);
      check(ok.status === 200 && (await matchRow(m.id)).status === "in_progress", "host starts with 2 of 4");
      await h.api("POST", `/matches/${m.id}/abandon`);
    },
  ],
  [
    "A guest leaving frees the seat; the next player takes the next turn order",
    async () => {
      const [h, g1, g2] = await players("SeatH", "SeatG1", "SeatG2");
      const m = await host(h, 3);
      const wh = await h.joinMatch(m.id);
      await g1.api("POST", `/matches/${m.id}/join`);
      const leave = await g1.api("POST", `/matches/${m.id}/abandon`);
      check(leave.status === 200, "guest leaves");
      const pl = await wh.waitFor((f) => f.type === "player_left", 2000, "player_left");
      check(pl.userId === g1.id && pl.playerCount === 1, "host hears the guest left");
      check((await matchRow(m.id)).status === "waiting", "table still open");
      check((await inList(h, m.id))?.playerCount === 1, "list shows the free seat");
      await g2.api("POST", `/matches/${m.id}/join`);
      await g1.api("POST", `/matches/${m.id}/join`);
      const s = await seated(m.id);
      check(new Set(s.map((r) => r.turn_order)).size === 3, "turn orders stay unique after a seat frees up", s);
      check((await matchRow(m.id)).status === "in_progress", "refilled table started");
      await h.api("POST", `/matches/${m.id}/abandon`);
      await h.closeAll();
    },
  ],
  [
    "Host tapping End closes the table for everyone",
    async () => {
      const [h, g] = await players("EndH", "EndG");
      const m = await host(h, 4);
      await g.api("POST", `/matches/${m.id}/join`);
      const wg = await g.joinMatch(m.id);
      await h.api("POST", `/matches/${m.id}/abandon`);
      const c = await wg.waitFor((f) => f.type === "table_closed", 2000, "table_closed");
      check(c.reason === "host_left", "guest told the host left");
      const row = await matchRow(m.id);
      check(row.status === "finished" && row.end_reason === "host_left", "table finished, reason host_left", row);
      check(!(await inList(g, m.id)), "closed table not listed");
      const { rows } = await db.query("select count(*)::int as n from match_players where match_id = $1 and result is not null", [m.id]);
      check(rows[0].n === 0, "no win/loss recorded for a table that never started");
      await g.closeAll();
    },
  ],
  [
    "Host's connection drops: back in time keeps the table, gone too long closes it",
    async () => {
      const [h, g] = await players("DropH", "DropG");
      const m = await host(h, 4);
      const wh = await h.joinMatch(m.id);
      await g.api("POST", `/matches/${m.id}/join`);
      const wg = await g.joinMatch(m.id);
      await wh.close();
      await sleep(GRACE / 3);
      await h.joinMatch(m.id);
      await sleep(GRACE + 400);
      check((await matchRow(m.id)).status === "waiting", "host came back in time: table still open");
      await h.closeAll();
      const c = await wg.waitFor((f) => f.type === "table_closed", GRACE + 2000, "table_closed");
      check(c.reason === "host_left", "host gone past the grace period closes the table");
      await g.closeAll();
    },
  ],
  [
    "A guest whose connection drops loses the seat after the grace period",
    async () => {
      const [h, g] = await players("GDropH", "GDropG");
      const m = await host(h, 4);
      const wh = await h.joinMatch(m.id);
      await g.api("POST", `/matches/${m.id}/join`);
      const wg = await g.joinMatch(m.id);
      await wg.close();
      const pl = await wh.waitFor((f) => f.type === "player_left", GRACE + 2000, "player_left");
      check(pl.userId === g.id, "guest's seat freed");
      check((await matchRow(m.id)).status === "waiting", "table still open for others");
      await h.api("POST", `/matches/${m.id}/abandon`);
      await h.closeAll();
    },
  ],
  [
    "Two players race for the last seat: exactly one gets it",
    async () => {
      const [h, a, b] = await players("RaceH", "RaceA", "RaceB");
      const m = await host(h, 2);
      const [ra, rb] = await Promise.all([
        a.api("POST", `/matches/${m.id}/join`),
        b.api("POST", `/matches/${m.id}/join`),
      ]);
      const wins = [ra, rb].filter((r) => r.status === 200);
      check(wins.length === 1, "one join succeeds, one is refused", [ra.status, rb.status]);
      check((await seated(m.id)).length === 2, "table has exactly 2 players");
      check((await matchRow(m.id)).status === "in_progress", "and it started");
      await h.api("POST", `/matches/${m.id}/abandon`);
    },
  ],
  [
    "Private tables: seat count respected, never listed, not joinable by id",
    async () => {
      const [h, a, b] = await players("PrivH", "PrivA", "PrivB");
      const bad = await h.api("POST", "/matches", { visibility: "open", seats: 5 });
      check(bad.status === 400, "5 seats refused");
      const r = await h.api("POST", "/matches", { visibility: "private", seats: 2 });
      check(r.body.match.visibility === "private" && r.body.match.seats === 2, "private 2-seat match");
      check(!(await inList(h, r.body.match.id)), "private match not in the open list");
      const byId = await a.api("POST", `/matches/${r.body.match.id}/join`);
      check(byId.status === 404, "can't join a private match without the code", byId.body);
      await a.api("POST", "/matches/join", { inviteCode: r.body.match.inviteCode });
      const full = await b.api("POST", "/matches/join", { inviteCode: r.body.match.inviteCode });
      check(full.status === 400 && /full/i.test(full.body.error), "third player refused: full", full.body);
      check((await matchRow(r.body.match.id)).status === "waiting", "private tables don't auto-start");
      const legacy = await h.api("POST", "/matches", {});
      check(legacy.body.match.visibility === "private" && legacy.body.match.seats === 4, "older apps still get private, 4 seats");
      await h.api("POST", `/matches/${r.body.match.id}/abandon`);
      await h.api("POST", `/matches/${legacy.body.match.id}/abandon`);
    },
  ],
  [
    "Sitting at a table ends a Quick Play search",
    async () => {
      const [h, s] = await players("QpH", "QpS");
      await s.api("POST", "/matchmaking/quick/join");
      const m = await host(h, 3);
      await s.api("POST", `/matches/${m.id}/join`);
      const st = await s.api("GET", "/matchmaking/quick");
      check(st.body.status === "idle", "searcher left the queue", st.body);
      await h.api("POST", `/matches/${m.id}/abandon`);
    },
  ],
  [
    "Leaving a 3-player public game drops just the leaver; the last two leaving ends it with no winner",
    async () => {
      const [h, g1, g2] = await players("LvH", "LvG1", "LvG2");
      const m = await host(h, 3);
      await g1.api("POST", `/matches/${m.id}/join`);
      await g2.api("POST", `/matches/${m.id}/join`);
      const wh = await h.joinMatch(m.id);
      const w1 = await g1.joinMatch(m.id);
      const w2 = await g2.joinMatch(m.id);

      const r = await g2.api("POST", `/matches/${m.id}/abandon`);
      check(r.status === 200, "leave accepted", r.body);
      const go = await w2.waitFor((f) => f.type === "game_over", 2000, "game_over (leaver)");
      check(go.reason === "abandon" && go.forfeitUserId === g2.id && go.winnerUserId === null, "leaver goes to results as a forfeit", go);
      const pf = await wh.waitFor((f) => f.type === "player_forfeited", 2000, "player_forfeited (host)");
      check(pf.userId === g2.id && pf.reason === "abandon", "others are told who left", pf);
      await w1.waitFor((f) => f.type === "state_update" && f.state.players[g2.id]?.isEliminated, 2000, "state shows leaver out");
      let row = await matchRow(m.id);
      check(row.status === "in_progress", "the game plays on for the other two", row);
      const res1 = await db.query("select user_id, result from match_players where match_id = $1", [m.id]);
      const byId = Object.fromEntries(res1.rows.map((x) => [x.user_id, x.result]));
      check(byId[g2.id] === "forfeit" && !byId[h.id] && !byId[g1.id], "only the leaver has a result so far", byId);
      const again = await g2.api("POST", `/matches/${m.id}/abandon`);
      check(again.status === 200 && (await matchRow(m.id)).status === "in_progress", "leaving twice changes nothing");
      const mine = await g2.api("GET", "/matches/mine");
      check(!JSON.stringify(mine.body).includes(m.id) || !(mine.body.matches ?? []).some((x) => x.matchId === m.id && x.status === "in_progress"), "the game is gone from the leaver's lobby");

      await g1.api("POST", `/matches/${m.id}/abandon`);
      const end = await wh.waitFor((f) => f.type === "game_over", 2000, "game_over (host)");
      check(end.winnerUserId === null && end.reason === "abandon", "down to two, leaving ends it with no winner", end);
      row = await matchRow(m.id);
      check(row.status === "finished" && row.winner_user_id === null && row.end_reason === "abandon", "finished, no winner, reason abandon", row);
      await h.closeAll();
      await g1.closeAll();
      await g2.closeAll();
    },
  ],
  [
    "Tables nobody starts close after the time limit",
    async () => {
      await stopServer();
      await startServer({ ...ENV, OPEN_TABLE_TTL_MS: "2000" });
      const [h, g] = await players("OldH", "OldG");
      const m = await host(h, 4);
      await g.api("POST", `/matches/${m.id}/join`);
      const wg = await g.joinMatch(m.id);
      const c = await wg.waitFor((f) => f.type === "table_closed", 5000, "table_closed");
      check(c.reason === "expired", "closed as expired");
      check((await matchRow(m.id)).end_reason === "expired", "reason saved");
      await g.closeAll();
    },
  ],
]);
