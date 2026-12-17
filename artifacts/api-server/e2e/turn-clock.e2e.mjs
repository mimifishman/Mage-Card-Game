// Phase 1b end-to-end: turn clock, two-miss forfeit, disconnect forfeit.
// Run: node e2e/build-e2e-server.mjs && node e2e/turn-clock.e2e.mjs
// Short timers stand in for the real 90 s clock and 60 s reconnect grace.
import {
  startServer,
  stopServer,
  players,
  quickMatch,
  friendMatch,
  startMatch,
  results,
  matchRow,
  passAction,
  check,
  sleep,
  db,
  runScenarios,
} from "./lib.mjs";

const CLOCK = 2500;
const GRACE = 2000;
const ENV = { TURN_CLOCK_MS: String(CLOCK), DISCONNECT_GRACE_MS: String(GRACE) };

await startServer(ENV);

/** Plays the holder's turn away with real actions (so misses reset). */
async function playOut(p, matchId) {
  for (let i = 0; i < 6; i++) {
    const s = await p.state(matchId);
    if (!s || s.turnClock?.holderId !== p.id) return;
    const r = await p.act(matchId, passAction(s, p.id));
    if (r.status !== 200) return r;
  }
}

await runScenarios("Phase 1b: turn clock and disconnects", [
  [
    "Quick Play match gets a clock; friend and vs-AI matches do not",
    async () => {
      const [a, b, c, d] = await players("ClockA", "ClockB", "FriendC", "FriendD");
      const mid = await quickMatch(a, b);
      const s = await a.state(mid);
      check(!!s.turnClock, "quick match state has turnClock");
      check(s.turnClock.holderId === s.activePlayerId, "clock is on the active player");
      check(s.turnClock.remainingMs > CLOCK - 1000 && s.turnClock.remainingMs <= CLOCK, "full time on the clock", s.turnClock);
      await a.api("POST", `/matches/${mid}/abandon`);

      const fid = await friendMatch(c, d);
      await startMatch(c, fid);
      const fs = await c.state(fid);
      check(fs && !fs.turnClock, "friend match has no turnClock");
      await c.api("POST", `/matches/${fid}/abandon`);

      const ai = await c.api("POST", "/matches", { vsAi: true });
      const as = await c.state(ai.body.match.id);
      check(as && !as.turnClock, "vs-AI match has no turnClock");
      await c.api("POST", `/matches/${ai.body.match.id}/abandon`);
    },
  ],
  [
    "A timeout ends the turn for the player and counts one miss",
    async () => {
      const [a, b] = await players("ToA", "ToB");
      const mid = await quickMatch(a, b);
      const wa = await a.joinMatch(mid);
      const wb = await b.joinMatch(mid);
      const s0 = await a.state(mid);
      const holder = s0.turnClock.holderId;
      const other = holder === a.id ? b.id : a.id;

      const t = await wb.waitFor((f) => f.type === "turn_timeout", CLOCK + 3000, "turn_timeout");
      check(t.userId === holder && t.misses === 1 && t.maxMisses === 2, "turn_timeout names the holder with 1 miss", t);
      const upd = await wa.waitFor((f) => f.type === "state_update" && f.state.activePlayerId === other, 3000, "next turn");
      check(upd.state.turnClock.holderId === other, "clock moved to the other player");
      check(upd.state.turnClock.misses[holder] === 1, "miss count is visible to players");
      check(upd.lastAction?.action?.type === "end_turn" && upd.lastAction.actorUserId === holder, "server ended the turn for them");
      const st = await matchRow(mid);
      check(st.status === "in_progress", "match continues after one miss");
      await a.api("POST", `/matches/${mid}/abandon`);
      await a.closeAll();
      await b.closeAll();
    },
  ],
  [
    "Two misses in a row forfeit: 1v1 ends with no winner",
    async () => {
      const [a, b] = await players("TwoA", "TwoB");
      const mid = await quickMatch(a, b);
      const wa = await a.joinMatch(mid);
      const wb = await b.joinMatch(mid);
      const holder = (await a.state(mid)).turnClock.holderId;
      const idler = holder === a.id ? a : b;
      const active = holder === a.id ? b : a;

      await wa.waitFor((f) => f.type === "turn_timeout" && f.misses === 1, CLOCK + 3000, "first miss");
      await sleep(300);
      await playOut(active, mid); // the other player plays normally
      const second = await wb.waitFor(
        (f) => f.type === "turn_timeout" && f.userId === idler.id && f.misses === 2,
        CLOCK + 3000,
        "second miss",
      );
      check(second.misses === 2, "second consecutive miss reported", second);
      const forf = await wa.waitFor((f) => f.type === "player_forfeited", 3000, "player_forfeited");
      check(forf.userId === idler.id && forf.reason === "timeout", "forfeit names the idle player, reason timeout", forf);
      const over = await wb.waitFor((f) => f.type === "game_over", 3000, "game_over");
      check(over.winnerUserId === null && over.forfeitUserId === idler.id, "game over with no winner", over);
      const row = await matchRow(mid);
      check(row.status === "finished" && row.winner_user_id === null, "match finished, no winner in DB");
      check(row.end_reason === "timeout", "end reason recorded as timeout", row.end_reason);
      const res = await results(mid);
      check(res[idler.name] === "forfeit" && res[active.name] === "no_result", "results: forfeit / no_result", res);
      await a.closeAll();
      await b.closeAll();
    },
  ],
  [
    "Acting on your own turn resets the miss count",
    async () => {
      const [a, b] = await players("ResetA", "ResetB");
      const mid = await quickMatch(a, b);
      const wa = await a.joinMatch(mid);
      await b.joinMatch(mid);
      const holder = (await a.state(mid)).turnClock.holderId;
      const first = holder === a.id ? a : b;
      const second = holder === a.id ? b : a;

      await wa.waitFor((f) => f.type === "turn_timeout" && f.userId === first.id, CLOCK + 3000, "first miss");
      await sleep(200);
      await playOut(second, mid);
      // first player now acts themselves on their turn
      await sleep(200);
      const s = await first.state(mid);
      check(s.turnClock.holderId === first.id && s.turnClock.misses[first.id] === 1, "first player is back on the clock with 1 miss", s.turnClock);
      await playOut(first, mid);
      const s2 = await first.state(mid);
      check(s2.turnClock.misses[first.id] === 0, "their own move reset the miss count", s2.turnClock);
      // second player idles once, first idles once more: still no forfeit
      const t = await wa.waitFor((f) => f.type === "turn_timeout" && f.userId === second.id, CLOCK + 3000, "second's miss");
      check(t.misses === 1, "other player's first miss");
      const t2 = await wa.waitFor((f) => f.type === "turn_timeout" && f.userId === first.id, CLOCK + 3000, "first's new miss");
      check(t2.misses === 1, "after a reset the next timeout counts as 1, not 2", t2);
      check((await matchRow(mid)).status === "in_progress", "match still in progress");
      await a.api("POST", `/matches/${mid}/abandon`);
      await a.closeAll();
      await b.closeAll();
    },
  ],
  [
    "(restart the server with a long turn clock so only disconnects matter)",
    async () => {
      await stopServer();
      await startServer({ ...ENV, TURN_CLOCK_MS: "60000", WS_HEARTBEAT_MS: "200", WS_DEAD_SOCKET_MS: "1000" });
    },
  ],
  [
    "Disconnect: back within the grace period, no forfeit",
    async () => {
      const [a, b] = await players("DcA", "DcB");
      const mid = await quickMatch(a, b);
      // Keep the clock out of the way for this check.
      const wa = await a.joinMatch(mid);
      const wb = await b.joinMatch(mid);
      await wb.close();
      const dc = await wa.waitFor((f) => f.type === "player_disconnected", 2000, "player_disconnected");
      check(dc.userId === b.id && dc.remainingMs === GRACE, "opponent told B disconnected with the grace time", dc);
      const g = await a.api("GET", `/matches/${mid}`);
      check(g.body.disconnectedPlayers?.some((d) => d.userId === b.id), "GET match lists B as disconnected", g.body.disconnectedPlayers);
      await sleep(GRACE / 3);
      await b.joinMatch(mid);
      const rc = await wa.waitFor((f) => f.type === "player_reconnected", 2000, "player_reconnected");
      check(rc.userId === b.id, "opponent told B is back");
      await sleep(GRACE + 300);
      const row = await matchRow(mid);
      check(row.status === "in_progress", "no forfeit after reconnecting (match still on)");
      await a.api("POST", `/matches/${mid}/abandon`);
      await a.closeAll();
      await b.closeAll();
    },
  ],
  [
    "Disconnect: gone past the grace period forfeits (no winner)",
    async () => {
      const [a, b] = await players("GoneA", "GoneB");
      const mid = await quickMatch(a, b);
      const wa = await a.joinMatch(mid);
      const wb = await b.joinMatch(mid);
      await wb.close();
      await wa.waitFor((f) => f.type === "player_disconnected", 2000, "player_disconnected");
      const forf = await wa.waitFor((f) => f.type === "player_forfeited", GRACE + 2000, "player_forfeited");
      check(forf.userId === b.id && forf.reason === "disconnect", "B forfeited for disconnecting", forf);
      const over = await wa.waitFor((f) => f.type === "game_over", 2000, "game_over");
      check(over.winnerUserId === null && over.reason === "disconnect", "game over, no winner, reason disconnect", over);
      const g = await a.api("GET", `/matches/${mid}`);
      check(g.body.match.endReason === "disconnect", "GET match reports endReason disconnect", g.body.match.endReason);
      check(g.body.players.find((p) => p.userId === b.id)?.result === "forfeit", "GET match shows B's forfeit result");
      const res = await results(mid);
      check(res[b.name] === "forfeit" && res[a.name] === "no_result", "results: forfeit / no_result", res);
      await a.closeAll();
    },
  ],
  [
    "A half-open socket (stops answering pings, never closes) counts as a disconnect",
    async () => {
      const [a, b] = await players("HalfA", "HalfB");
      const mid = await quickMatch(a, b);
      const wa = await a.joinMatch(mid);
      const wb = await b.joinMatch(mid, { manualPong: true });
      await sleep(700); // a few heartbeats answered
      wb.answerPings = false;
      const dc = await wa.waitFor((f) => f.type === "player_disconnected", 4000, "player_disconnected");
      check(dc.userId === b.id, "server dropped the silent socket and started B's grace period");
      check(wb.closed, "the silent socket was terminated");
      await a.api("POST", `/matches/${mid}/abandon`);
      await a.closeAll();
    },
  ],
  [
    "Friend matches ignore disconnects",
    async () => {
      const [a, b] = await players("FdA", "FdB");
      const mid = await friendMatch(a, b);
      await startMatch(a, mid);
      const wa = await a.joinMatch(mid);
      const wb = await b.joinMatch(mid);
      await wb.close();
      await sleep(GRACE + 500);
      check(!wa.frames.some((f) => f.type === "player_disconnected"), "no disconnect notice in a friend match");
      check((await matchRow(mid)).status === "in_progress", "friend match still in progress");
      await a.api("POST", `/matches/${mid}/abandon`);
      await a.closeAll();
    },
  ],
  [
    "3 players: a forfeiting player drops out and the others play on",
    async () => {
      const [a, b, c] = await players("TriA", "TriB", "TriC");
      const mid = await friendMatch(a, b, c);
      // Stand-in for a Phase 2 open table: same code path as any public match.
      await db.query("update matches set visibility = 'open' where id = $1", [mid]);
      await startMatch(a, mid);
      const wa = await a.joinMatch(mid);
      const wb = await b.joinMatch(mid);
      const wc = await c.joinMatch(mid);
      const s0 = await a.state(mid);
      check(!!s0.turnClock, "3-player public match has a clock");
      await wc.close();
      const forf = await wa.waitFor((f) => f.type === "player_forfeited", GRACE + 2000, "player_forfeited");
      check(forf.userId === c.id, "C forfeited");
      const upd = await wb.waitFor((f) => f.type === "state_update", 2000, "state_update after forfeit");
      check(upd.state.players[c.id].isEliminated, "C is out in everyone's view");
      check(!wa.frames.some((f) => f.type === "game_over") && !wb.frames.some((f) => f.type === "game_over"), "A and B got no game_over");
      check((await matchRow(mid)).status === "in_progress", "match goes on");
      const res = await results(mid);
      check(res[c.name] === "forfeit" && res[a.name] === null && res[b.name] === null, "C recorded as forfeit now, others pending", res);
      const mine = await c.api("GET", "/matches/mine");
      check(!mine.body.matches.some((m) => m.matchId === mid), "match no longer listed as C's open match");
      check(upd.state.turnClock.holderId !== c.id, "clock is not on the forfeited player");
      // Now B disconnects too: one left standing ends it with no winner.
      await wb.close();
      const over = await wa.waitFor((f) => f.type === "game_over", GRACE + 2000, "game_over");
      check(over.winnerUserId === null, "last forfeit ends the match with no winner");
      const res2 = await results(mid);
      check(res2[c.name] === "forfeit" && res2[b.name] === "forfeit" && res2[a.name] === "no_result", "final results keep C's forfeit", res2);
      await a.closeAll();
    },
  ],
  [
    "Server restart: clocks resume with a fresh deadline",
    async () => {
      await stopServer();
      await startServer(ENV);
      const [a, b] = await players("RsA", "RsB");
      const mid = await quickMatch(a, b);
      await sleep(CLOCK / 2);
      await stopServer();
      await startServer(ENV);
      await sleep(300);
      const s = await a.state(mid);
      check(s.turnClock.remainingMs > CLOCK - 800, "deadline restarted in full after restart", s.turnClock);
      const wa = await a.joinMatch(mid);
      const t = await wa.waitFor((f) => f.type === "turn_timeout", CLOCK + 3000, "turn_timeout after restart");
      check(t.misses === 1, "the resumed clock still fires");
      await a.api("POST", `/matches/${mid}/abandon`);
      await a.closeAll();
    },
  ],
]);
