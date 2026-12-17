// Helpers for the local end-to-end scripts: start the e2e server build, act
// as several players over HTTP and WebSocket, and assert on what they see.
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import WebSocket from "ws";

const here = path.dirname(fileURLToPath(import.meta.url));
export const PORT = Number(process.env.E2E_PORT ?? 8099);
export const BASE = `http://localhost:${PORT}`;
export const DATABASE_URL = process.env.DATABASE_URL ?? "postgres://postgres:pg@localhost:5432/mage";
export const RUN = Date.now().toString(36).slice(-5);

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
let passes = 0;
export function check(cond, label, extra) {
  if (cond) {
    passes++;
    console.log(`  ✓ ${label}`);
  } else {
    failures++;
    console.log(`  ✗ ${label}`, extra !== undefined ? JSON.stringify(extra).slice(0, 400) : "");
  }
}
export function summary() {
  console.log(`\n${passes} passed, ${failures} failed`);
  return failures;
}

export const db = new pg.Pool({ connectionString: DATABASE_URL, max: 3 });

let server = null;
let serverLog = [];
export async function startServer(env = {}) {
  serverLog = [];
  server = spawn(process.execPath, [path.join(here, "dist/index.mjs")], {
    env: { ...process.env, NODE_ENV: "development", PORT: String(PORT), DATABASE_URL, LOG_LEVEL: "info", ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.on("data", (d) => serverLog.push(d.toString()));
  server.stderr.on("data", (d) => serverLog.push(d.toString()));
  for (let i = 0; i < 100; i++) {
    try {
      const res = await fetch(`${BASE}/api/healthz`).catch(() => fetch(`${BASE}/api/health`));
      if (res.status < 500) return;
    } catch {
      // not up yet
    }
    await sleep(100);
  }
  throw new Error("server did not start:\n" + serverLog.join(""));
}
export async function stopServer() {
  if (!server) return;
  const s = server;
  server = null;
  s.kill("SIGTERM");
  await new Promise((r) => s.once("exit", r));
}
export function serverOutput() {
  return serverLog.join("");
}

export class Player {
  constructor(name) {
    this.name = `${name}${RUN}`;
    this.id = null;
    this.sockets = [];
  }

  async api(method, url, body) {
    const res = await fetch(`${BASE}/api${url}`, {
      method,
      headers: { "content-type": "application/json", "x-test-user": this.name },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let json = null;
    try {
      json = await res.json();
    } catch {
      // empty body
    }
    return { status: res.status, body: json };
  }

  async init() {
    const r = await this.api("GET", "/game/status");
    if (r.status !== 200) throw new Error(`login failed for ${this.name}: ${r.status}`);
    this.id = r.body.userId;
    return this;
  }

  /** Opens a match socket and waits until the server has put it in the room. */
  async joinMatch(matchId, opts = {}) {
    const sock = await this.connect(`matchId=${matchId}`, opts);
    await sock.waitFor((f) => f.type === "reconnect_state" || f.type === "joined_match", 5000, "reconnect_state");
    return sock;
  }

  /** Opens a socket (`/ws?<query>`) that records every frame it receives. */
  async connect(query = "", opts = {}) {
    const ws = new WebSocket(`ws://localhost:${PORT}/ws${query ? `?${query}` : ""}`, [`bearer-${this.name}`], {
      autoPong: !opts.manualPong,
    });
    const sock = { ws, frames: [], closed: false, answerPings: true };
    if (opts.manualPong) {
      // Answer pings only while answerPings is true: lets a test fake a
      // half-open phone socket that stops answering without closing.
      ws.on("ping", (data) => {
        if (sock.answerPings) ws.pong(data);
      });
    }
    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.type !== "ping") sock.frames.push({ ...msg, at: Date.now() });
      } catch {
        // ignore
      }
    });
    ws.on("close", () => {
      sock.closed = true;
    });
    await new Promise((resolve, reject) => {
      ws.once("open", resolve);
      ws.once("error", reject);
    });
    this.sockets.push(sock);
    sock.waitFor = (pred, ms = 10_000, label = "frame") => waitForFrame(sock, pred, ms, label);
    sock.close = () =>
      new Promise((r) => {
        if (sock.closed) return r();
        ws.once("close", r);
        ws.close();
      });
    sock.send = (obj) => ws.send(JSON.stringify(obj));
    return sock;
  }

  async closeAll() {
    await Promise.all(this.sockets.map((s) => s.close()));
    this.sockets = [];
  }

  async state(matchId) {
    const r = await this.api("GET", `/matches/${matchId}/state`);
    return r.body?.state ?? null;
  }

  async act(matchId, action) {
    return this.api("POST", `/matches/${matchId}/actions`, action);
  }
}

async function waitForFrame(sock, pred, ms, label) {
  const start = Date.now();
  let seen = 0;
  while (Date.now() - start < ms) {
    for (; seen < sock.frames.length; seen++) {
      const f = sock.frames[seen];
      if (pred(f)) {
        sock.frames.splice(0, seen + 1);
        return f;
      }
    }
    await sleep(25);
  }
  throw new Error(`timed out waiting for ${label}; got: ${sock.frames.map((f) => f.type).join(",")}`);
}

export async function players(...names) {
  return Promise.all(names.map((n) => new Player(n).init()));
}

/** Pairs two players through Quick Play; returns the match id. */
export async function quickMatch(a, b) {
  const r1 = await a.api("POST", "/matchmaking/quick/join");
  if (r1.body?.status !== "searching") throw new Error(`A not searching: ${JSON.stringify(r1.body)}`);
  const r2 = await b.api("POST", "/matchmaking/quick/join");
  if (r2.body?.status !== "matched") throw new Error(`B not matched: ${JSON.stringify(r2.body)}`);
  return r2.body.matchId;
}

/** A friend (invite-code) match with these players, started by the first. */
export async function friendMatch(host, ...others) {
  const c = await host.api("POST", "/matches", {});
  for (const p of others) await p.api("POST", "/matches/join", { inviteCode: c.body.match.inviteCode });
  return c.body.match.id;
}

export async function startMatch(host, matchId) {
  return host.api("POST", `/matches/${matchId}/start`);
}

export async function results(matchId) {
  const { rows } = await db.query(
    "select u.display_name as name, mp.result from match_players mp join users u on u.id = mp.user_id where mp.match_id = $1",
    [matchId],
  );
  return Object.fromEntries(rows.map((r) => [r.name, r.result]));
}

export async function matchRow(matchId) {
  const { rows } = await db.query("select * from matches where id = $1", [matchId]);
  return rows[0];
}

/** Ends the holder's turn (or passes whatever they are asked to decide). */
export function passAction(state, userId) {
  switch (state.phase) {
    case "declare_blocks": {
      const blocks = {};
      for (const a of state.attacks) if (a.targetPlayerId === userId) blocks[a.attackerCardId] = "pass";
      return { type: "confirm_declare_blocks", blocks };
    }
    case "duel_attacker_turn":
    case "duel_blocker_turn":
      return { type: "duel_pass" };
    case "respond_to_club":
      return { type: "confirm_club_response" };
    case "discard":
      return { type: "discard_to_end_turn", cardId: state.myHand[0] };
    default:
      return { type: "end_turn" };
  }
}

/** Runs a scenario list, stopping the server and pool at the end. */
export async function runScenarios(title, scenarios) {
  console.log(`\n=== ${title} (run ${RUN}) ===`);
  for (const [name, fn] of scenarios) {
    console.log(`\n▶ ${name}`);
    try {
      await fn();
    } catch (err) {
      check(false, `${name} threw: ${err?.message ?? err}`);
    }
  }
  await stopServer();
  await db.end();
  const failed = summary();
  if (failed > 0 && process.env.E2E_SHOW_LOG) console.log(serverOutput().slice(-8000));
  process.exit(failed > 0 ? 1 : 0);
}
