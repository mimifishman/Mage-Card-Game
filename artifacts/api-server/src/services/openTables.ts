import {
  finishMatch,
  getMatchWithPlayers,
  joinWaitingMatch,
  listOpenTables,
  removePlayerFromWaitingMatch,
  type MatchEndReason,
  type OpenTable,
} from "../repositories/matchRepository";
import { db, matchesTable } from "@workspace/db";
import { and, eq, lt } from "drizzle-orm";
import { withMatchLock } from "../lib/matchLock";
import { logger } from "../lib/logger";
import {
  addMatchPresenceListener,
  broadcastToMatch,
  getConnectedUserIds,
  onLobbyWatcherOpened,
  sendToLobbyWatchers,
} from "../ws/manager";
import { initializeAndStartMatch } from "./matchStart";
import { quickPlayQueue } from "./quickPlay";

/**
 * Open lobby (Phase 2): tables anyone can join from the Browse tables list,
 * like online Magic or poker.
 *
 * - The host picks 2-4 seats. The table starts on its own when full; the
 *   host can start early once 2 players are in (the usual /start).
 * - The table closes if the host leaves the waiting room (taps End, or their
 *   connection stays gone for a short grace), or after 10 minutes unstarted.
 * - A guest who leaves (or whose connection stays gone) frees their seat.
 * - Started open tables are public matches: turn clock, disconnect forfeits
 *   and stranger rematch all apply.
 */
export const DEFAULT_TABLE_TTL_MS = 10 * 60_000;
export const DEFAULT_WAITING_GRACE_MS = 30_000;

function envMs(name: string, fallback: number): number {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw > 0 ? raw : fallback;
}
export const tableTtlMs = () => envMs("OPEN_TABLE_TTL_MS", DEFAULT_TABLE_TTL_MS);
export const waitingGraceMs = () => envMs("OPEN_TABLE_GRACE_MS", DEFAULT_WAITING_GRACE_MS);

export interface OpenTableView extends OpenTable {
  /** How long the table has been waiting. */
  waitingMs: number;
  /** Time left before it closes unstarted. */
  closesInMs: number;
}

export async function openTablesView(): Promise<OpenTableView[]> {
  const now = Date.now();
  const ttl = tableTtlMs();
  return (await listOpenTables()).map((t) => {
    const age = now - new Date(t.createdAt).getTime();
    return { ...t, waitingMs: Math.max(0, age), closesInMs: Math.max(0, ttl - age) };
  });
}

// ── Live list for Browse tables sockets ─────────────────────────────────────
let lobbyTimer: ReturnType<typeof setTimeout> | null = null;

/** Pushes the table list to every Browse tables screen (coalesced). */
export function notifyLobbyChanged(): void {
  if (lobbyTimer) return;
  lobbyTimer = setTimeout(() => {
    lobbyTimer = null;
    openTablesView()
      .then((tables) => sendToLobbyWatchers({ type: "open_tables", tables }))
      .catch((err) => logger.warn({ err }, "Failed to push open tables"));
  }, 150);
  lobbyTimer.unref?.();
}

onLobbyWatcherOpened((send) => {
  openTablesView()
    .then((tables) => send({ type: "open_tables", tables }))
    .catch((err) => logger.warn({ err }, "Failed to send open tables"));
});

// ── Joining, leaving, closing ───────────────────────────────────────────────
export type JoinResult =
  | { ok: true; matchId: string; inviteCode: string; status: "waiting" | "in_progress"; isRejoin: boolean }
  | { ok: false; error: string; status?: number };

/**
 * Seats a player at a waiting match (open table or invite code), serialized
 * per match so the last seat goes to exactly one player. An open table that
 * fills up starts right away.
 */
export function joinTable(matchId: string, userId: string, opts: { requireOpen?: boolean } = {}): Promise<JoinResult> {
  return withMatchLock(matchId, async () => {
    const before = await getMatchWithPlayers(matchId);
    if (!before) return { ok: false, error: "Match not found", status: 404 };
    if (opts.requireOpen && before.match.visibility !== "open") {
      return { ok: false, error: "That table isn't open", status: 404 };
    }
    const joined = await joinWaitingMatch(matchId, userId);
    if (!joined.ok) return { ok: false, error: joined.error, status: 409 };

    const match = joined.match;
    if (joined.isRejoin) {
      return { ok: true, matchId, inviteCode: match.inviteCode, status: match.status === "in_progress" ? "in_progress" : "waiting", isRejoin: true };
    }

    // Sitting down at a table ends any Quick Play search.
    await quickPlayQueue.leave(userId).catch(() => undefined);

    broadcastToMatch(matchId, {
      type: "player_joined",
      matchId,
      userId,
      playerCount: joined.playerCount,
    });

    let status: "waiting" | "in_progress" = "waiting";
    if (match.visibility === "open" && (joined.playerCount ?? 0) >= (match.seats ?? 4)) {
      const started = await initializeAndStartMatch(matchId);
      if (started.ok) {
        status = "in_progress";
        logger.info({ matchId, players: joined.playerCount }, "Open table full; started");
      } else {
        logger.error({ matchId, error: started.error }, "Failed to auto-start full open table");
      }
    }
    if (match.visibility === "open") notifyLobbyChanged();
    return { ok: true, matchId, inviteCode: match.inviteCode, status, isRejoin: false };
  });
}

/** A guest leaves an open table before it starts: their seat frees up. */
export function leaveTable(matchId: string, userId: string): Promise<boolean> {
  return withMatchLock(matchId, async () => {
    const removed = await removePlayerFromWaitingMatch(matchId, userId);
    if (removed) {
      const data = await getMatchWithPlayers(matchId);
      broadcastToMatch(matchId, {
        type: "player_left",
        matchId,
        userId,
        playerCount: data?.players.length ?? 0,
      });
      notifyLobbyChanged();
      logger.info({ matchId, userId }, "Guest left open table");
    }
    return removed;
  });
}

/** Closes an open table that hasn't started (host left, or it expired). */
export function closeTable(matchId: string, reason: Extract<MatchEndReason, "host_left" | "expired">): Promise<boolean> {
  return withMatchLock(matchId, async () => {
    const data = await getMatchWithPlayers(matchId);
    if (!data || data.match.status !== "waiting" || data.match.visibility !== "open") return false;
    const closed = await finishMatch(matchId, null, { reason });
    if (closed) {
      broadcastToMatch(matchId, { type: "table_closed", matchId, reason });
      notifyLobbyChanged();
      logger.info({ matchId, reason }, "Open table closed");
    }
    return closed;
  });
}

/** Starts a waiting match for its host (the existing Start button), once. */
export function startTable(matchId: string) {
  return withMatchLock(matchId, async () => {
    const data = await getMatchWithPlayers(matchId);
    if (!data) return { ok: false as const, error: "Match not found" };
    if (data.match.status !== "waiting") return { ok: false as const, error: "Match has already started or finished" };
    if (data.players.length < 2) return { ok: false as const, error: "Need at least 2 players to start" };
    const started = await initializeAndStartMatch(matchId);
    if (data.match.visibility === "open") notifyLobbyChanged();
    return started.ok ? { ok: true as const } : { ok: false as const, error: started.error };
  });
}

// ── Leaving the waiting room by losing the connection ──────────────────────
const waitingTimers = new Map<string, ReturnType<typeof setTimeout>>();
const keyOf = (matchId: string, userId: string) => `${matchId}:${userId}`;

async function waitingPlayerLeft(matchId: string, userId: string): Promise<void> {
  const data = await getMatchWithPlayers(matchId);
  if (!data || data.match.status !== "waiting" || data.match.visibility !== "open") return;
  if (!data.players.some((p) => p.userId === userId)) return;
  if (getConnectedUserIds(matchId).includes(userId)) return;
  const key = keyOf(matchId, userId);
  if (waitingTimers.has(key)) return;
  const isHost = data.match.createdBy === userId;
  const timer = setTimeout(() => {
    waitingTimers.delete(key);
    if (getConnectedUserIds(matchId).includes(userId)) return;
    const done = isHost ? closeTable(matchId, "host_left") : leaveTable(matchId, userId);
    done.catch((err) => logger.error({ err, matchId, userId }, "Waiting-room cleanup failed"));
  }, waitingGraceMs());
  timer.unref?.();
  waitingTimers.set(key, timer);
}

addMatchPresenceListener({
  joined(matchId, userId) {
    const key = keyOf(matchId, userId);
    const timer = waitingTimers.get(key);
    if (timer) {
      clearTimeout(timer);
      waitingTimers.delete(key);
    }
  },
  left(matchId, userId) {
    waitingPlayerLeft(matchId, userId).catch((err) => {
      logger.warn({ err, matchId, userId }, "Waiting-room presence check failed");
    });
  },
});

// ── Expiry sweep ────────────────────────────────────────────────────────────
export async function closeExpiredTables(now = Date.now()): Promise<number> {
  const cutoff = new Date(now - tableTtlMs());
  const rows = await db
    .select({ id: matchesTable.id })
    .from(matchesTable)
    .where(
      and(
        eq(matchesTable.status, "waiting"),
        eq(matchesTable.visibility, "open"),
        lt(matchesTable.createdAt, cutoff),
      ),
    );
  let closed = 0;
  for (const { id } of rows) {
    if (await closeTable(id, "expired")) closed++;
  }
  return closed;
}

let sweeper: ReturnType<typeof setInterval> | null = null;
export function startOpenTableSweeper(): void {
  if (sweeper) return;
  const every = Math.min(30_000, Math.max(250, Math.floor(tableTtlMs() / 4)));
  sweeper = setInterval(() => {
    closeExpiredTables().catch((err) => logger.warn({ err }, "Open table sweep failed"));
  }, every);
  sweeper.unref?.();
}
