import { db } from "@workspace/db";
import {
  matchesTable,
  matchPlayersTable,
  gameStateTable,
  gameActionsLogTable,
  usersTable,
} from "@workspace/db/schema";
import { eq, and, or, inArray, isNull, sql } from "drizzle-orm";
import type { GameState as EngineGameState } from "../game/types";
import type { GameAction } from "../game/actions";
import type { MatchResult } from "@workspace/db/schema";
import { planMatchResults } from "../services/matchResults";
import { emitMatchFinished } from "../lib/matchEvents";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

function generateInviteCode(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

/** Most seats a table can have, and the default for older matches. */
export const MAX_SEATS = 4;

export function seatsOf(match: { seats: number | null }): number {
  return match.seats ?? MAX_SEATS;
}

export async function createMatch(
  hostUserId: string,
  opts: { visibility?: "private" | "open"; seats?: number } = {},
) {
  const inviteCode = generateInviteCode();
  const [match] = await db
    .insert(matchesTable)
    .values({
      createdBy: hostUserId,
      inviteCode,
      visibility: opts.visibility ?? "private",
      seats: opts.seats ?? null,
    })
    .returning();
  if (!match) throw new Error("Failed to create match");

  await db.insert(matchPlayersTable).values({
    matchId: match.id,
    userId: hostUserId,
    turnOrder: 0,
  });

  return match;
}

export async function getMatchByCode(inviteCode: string) {
  const [match] = await db
    .select()
    .from(matchesTable)
    .where(eq(matchesTable.inviteCode, inviteCode.toUpperCase()));
  return match ?? null;
}

export async function joinMatchByCode(inviteCode: string, userId: string) {
  const match = await getMatchByCode(inviteCode);
  if (!match) return { ok: false as const, error: "Match not found" };
  return joinWaitingMatch(match.id, userId);
}

/**
 * Seats a player in a waiting match (or reports a rejoin). Callers serialize
 * per match (services/openTables.ts) so two joiners can't take the last seat.
 */
export async function joinWaitingMatch(matchId: string, userId: string) {
  const [match] = await db.select().from(matchesTable).where(eq(matchesTable.id, matchId));
  if (!match) return { ok: false as const, error: "Match not found" };

  const players = await db
    .select()
    .from(matchPlayersTable)
    .where(eq(matchPlayersTable.matchId, match.id));

  const alreadyJoined = players.some((p) => p.userId === userId);

  if (match.status === "in_progress") {
    if (alreadyJoined) return { ok: true as const, match, isRejoin: true };
    return { ok: false as const, error: "Match already started or finished" };
  }

  if (match.status !== "waiting") return { ok: false as const, error: "Match already started or finished" };

  if (alreadyJoined) return { ok: true as const, match, isRejoin: true };

  if (players.length >= seatsOf(match)) return { ok: false as const, error: "Match is full" };

  // Seats can free up (a player leaving an open table), so take the next
  // number after the highest rather than the count.
  const nextOrder = players.reduce((max, p) => Math.max(max, p.turnOrder), -1) + 1;
  await db.insert(matchPlayersTable).values({
    matchId: match.id,
    userId,
    turnOrder: nextOrder,
  });

  return { ok: true as const, match, isRejoin: false, playerCount: players.length + 1 };
}

/** Frees a player's seat at a table that hasn't started. */
export async function removePlayerFromWaitingMatch(matchId: string, userId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [match] = await tx
      .select({ status: matchesTable.status })
      .from(matchesTable)
      .where(eq(matchesTable.id, matchId))
      .for("update");
    if (!match || match.status !== "waiting") return false;
    const removed = await tx
      .delete(matchPlayersTable)
      .where(and(eq(matchPlayersTable.matchId, matchId), eq(matchPlayersTable.userId, userId)))
      .returning({ id: matchPlayersTable.id });
    return removed.length > 0;
  });
}

export interface OpenTable {
  matchId: string;
  hostUserId: string;
  hostName: string;
  seats: number;
  playerCount: number;
  players: { userId: string; displayName: string }[];
  createdAt: string;
}

/** Open tables still waiting for players, oldest first. */
export async function listOpenTables(): Promise<OpenTable[]> {
  const rows = await db
    .select()
    .from(matchesTable)
    .where(and(eq(matchesTable.status, "waiting"), eq(matchesTable.visibility, "open")))
    .orderBy(matchesTable.createdAt);
  if (rows.length === 0) return [];
  const playerRows = await db
    .select({
      matchId: matchPlayersTable.matchId,
      userId: matchPlayersTable.userId,
      turnOrder: matchPlayersTable.turnOrder,
      displayName: usersTable.displayName,
    })
    .from(matchPlayersTable)
    .innerJoin(usersTable, eq(matchPlayersTable.userId, usersTable.id))
    .where(inArray(matchPlayersTable.matchId, rows.map((r) => r.id)))
    .orderBy(matchPlayersTable.turnOrder);
  return rows.map((m) => {
    const players = playerRows
      .filter((p) => p.matchId === m.id)
      .map((p) => ({ userId: p.userId, displayName: p.displayName }));
    return {
      matchId: m.id,
      hostUserId: m.createdBy,
      hostName: players.find((p) => p.userId === m.createdBy)?.displayName ?? "Host",
      seats: seatsOf(m),
      playerCount: players.length,
      players,
      createdAt: m.createdAt.toISOString(),
    };
  });
}

export async function getMatchWithPlayers(matchId: string) {
  const [match] = await db
    .select()
    .from(matchesTable)
    .where(eq(matchesTable.id, matchId));
  if (!match) return null;

  const rows = await db
    .select({
      userId: matchPlayersTable.userId,
      turnOrder: matchPlayersTable.turnOrder,
      life: matchPlayersTable.life,
      isEliminated: matchPlayersTable.isEliminated,
      result: matchPlayersTable.result,
      joinedAt: matchPlayersTable.joinedAt,
      displayName: usersTable.displayName,
      providerUserId: usersTable.providerUserId,
    })
    .from(matchPlayersTable)
    .innerJoin(usersTable, eq(matchPlayersTable.userId, usersTable.id))
    .where(eq(matchPlayersTable.matchId, matchId));

  return { match, players: rows };
}

/**
 * Creates a solo match: the human host at turnOrder 0 and the AI opponent at
 * turnOrder 1. The caller is expected to start the match immediately.
 */
export async function createVsAiMatch(
  hostUserId: string,
  botUserId: string,
  botPersona?: string,
) {
  const inviteCode = generateInviteCode();
  const [match] = await db
    .insert(matchesTable)
    .values({ createdBy: hostUserId, inviteCode, botPersona: botPersona ?? null })
    .returning();
  if (!match) throw new Error("Failed to create match");

  await db.insert(matchPlayersTable).values([
    { matchId: match.id, userId: hostUserId, turnOrder: 0 },
    { matchId: match.id, userId: botUserId, turnOrder: 1 },
  ]);

  return match;
}

/**
 * Creates a Quick Play 1v1 between two queued players. The player who waited
 * longer is recorded as the host; who goes first is still drawn by the engine.
 * The caller starts the match immediately.
 */
export async function createQuickMatch(firstUserId: string, secondUserId: string) {
  return db.transaction(async (tx) => {
    const [match] = await tx
      .insert(matchesTable)
      .values({ createdBy: firstUserId, inviteCode: generateInviteCode(), visibility: "quick" })
      .returning();
    if (!match) throw new Error("Failed to create quick match");

    await tx.insert(matchPlayersTable).values([
      { matchId: match.id, userId: firstUserId, turnOrder: 0 },
      { matchId: match.id, userId: secondUserId, turnOrder: 1 },
    ]);
    return match;
  });
}

export async function isMatchHost(matchId: string, userId: string): Promise<boolean> {
  const [match] = await db
    .select()
    .from(matchesTable)
    .where(and(eq(matchesTable.id, matchId), eq(matchesTable.createdBy, userId)));
  return !!match;
}

export async function isMatchPlayer(matchId: string, userId: string): Promise<boolean> {
  const [row] = await db
    .select()
    .from(matchPlayersTable)
    .where(
      and(eq(matchPlayersTable.matchId, matchId), eq(matchPlayersTable.userId, userId)),
    );
  return !!row;
}

export async function getMatchPlayerOrder(matchId: string): Promise<string[]> {
  const players = await db
    .select()
    .from(matchPlayersTable)
    .where(eq(matchPlayersTable.matchId, matchId))
    .orderBy(matchPlayersTable.turnOrder);
  return players.map((p) => p.userId);
}

export async function startMatch(matchId: string, engineState: EngineGameState): Promise<void> {
  await db
    .update(matchesTable)
    .set({
      status: "in_progress",
      startedAt: new Date(),
      currentTurnPlayerId: engineState.activePlayerId,
      turnNumber: engineState.turnNumber,
    })
    .where(eq(matchesTable.id, matchId));

  await db.insert(gameStateTable).values({
    matchId,
    fullState: engineState as unknown as Record<string, unknown>,
    deck: engineState.deck as unknown as Record<string, unknown>,
    abyss: engineState.abyss as unknown as Record<string, unknown>,
    handByPlayer: Object.fromEntries(
      Object.entries(engineState.players).map(([id, p]) => [id, p.hand]),
    ) as unknown as Record<string, unknown>,
    courtByPlayer: Object.fromEntries(
      Object.entries(engineState.players).map(([id, p]) => [id, p.court]),
    ) as unknown as Record<string, unknown>,
  });
}

export async function loadEngineState(matchId: string): Promise<EngineGameState | null> {
  const [row] = await db
    .select()
    .from(gameStateTable)
    .where(eq(gameStateTable.matchId, matchId));
  if (!row || !row.fullState) return null;
  const state = row.fullState as unknown as EngineGameState;
  return {
    ...state,
    hasAttackedThisTurn: state.hasAttackedThisTurn ?? false,
  };
}

export async function saveEngineState(matchId: string, engineState: EngineGameState): Promise<void> {
  // Keep match_players.life / is_eliminated mirroring the engine state so
  // lobby/scoreboard views (which read match_players, not the JSONB state)
  // never show stale life totals.
  const playerSyncs = Object.values(engineState.players).map((p) =>
    db
      .update(matchPlayersTable)
      .set({ life: p.life, isEliminated: p.isEliminated })
      .where(
        and(
          eq(matchPlayersTable.matchId, matchId),
          eq(matchPlayersTable.userId, p.id),
        ),
      ),
  );

  await Promise.all([
    ...playerSyncs,
    db
      .update(gameStateTable)
      .set({
        fullState: engineState as unknown as Record<string, unknown>,
        deck: engineState.deck as unknown as Record<string, unknown>,
        abyss: engineState.abyss as unknown as Record<string, unknown>,
        handByPlayer: Object.fromEntries(
          Object.entries(engineState.players).map(([id, p]) => [id, p.hand]),
        ) as unknown as Record<string, unknown>,
        courtByPlayer: Object.fromEntries(
          Object.entries(engineState.players).map(([id, p]) => [id, p.court]),
        ) as unknown as Record<string, unknown>,
        updatedAt: new Date(),
      })
      .where(eq(gameStateTable.matchId, matchId)),
    db
      .update(matchesTable)
      .set({
        currentTurnPlayerId: engineState.activePlayerId,
        turnNumber: engineState.turnNumber,
      })
      .where(eq(matchesTable.id, matchId)),
  ]);
}

/**
 * Marks a match finished and, if it had started, records each player's result
 * (see services/matchResults.ts). Idempotent: a match that is already finished
 * is left alone, so two racing finish paths can't record results twice.
 * Returns true when this call is the one that finished the match.
 */
export type MatchEndReason =
  | "win"
  | "abandon"
  | "timeout"
  | "disconnect"
  /** Open table closed before it started: the host left, or nobody came in time. */
  | "host_left"
  | "expired";

export async function finishMatch(
  matchId: string,
  winnerUserId: string | null,
  opts: { forfeitUserId?: string | null; reason?: MatchEndReason } = {},
): Promise<boolean> {
  const finished = await db.transaction(async (tx) => {
    const [current] = await tx
      .select({ status: matchesTable.status })
      .from(matchesTable)
      .where(eq(matchesTable.id, matchId))
      .for("update");
    if (!current || current.status === "finished") return false;

    await tx
      .update(matchesTable)
      .set({
        status: "finished",
        finishedAt: new Date(),
        winnerUserId,
        endReason: opts.reason ?? (winnerUserId ? "win" : null),
      })
      .where(eq(matchesTable.id, matchId));

    if (current.status === "in_progress") {
      // Players who already have a result (forfeited out of a 3-4 player game
      // that played on) keep it.
      const players = await tx
        .select({ userId: matchPlayersTable.userId })
        .from(matchPlayersTable)
        .where(and(eq(matchPlayersTable.matchId, matchId), isNull(matchPlayersTable.result)));
      await writeMatchResults(
        tx,
        matchId,
        planMatchResults(players.map((p) => p.userId), winnerUserId, opts.forfeitUserId),
      );
    }
    return true;
  });
  if (finished) emitMatchFinished(matchId);
  return finished;
}

/**
 * Records one player's result while the match goes on without them (a
 * forfeit out of a 3-4 player game). finishMatch leaves it alone later.
 */
export async function setPlayerResult(
  matchId: string,
  userId: string,
  result: MatchResult,
): Promise<void> {
  await db
    .update(matchPlayersTable)
    .set({ result })
    .where(and(eq(matchPlayersTable.matchId, matchId), eq(matchPlayersTable.userId, userId)));
}

/** Writes match_players.result for each listed player of one match. */
export async function writeMatchResults(
  tx: Tx,
  matchId: string,
  results: Record<string, MatchResult>,
): Promise<void> {
  for (const [userId, result] of Object.entries(results)) {
    await tx
      .update(matchPlayersTable)
      .set({ result })
      .where(and(eq(matchPlayersTable.matchId, matchId), eq(matchPlayersTable.userId, userId)));
  }
}

/**
 * Makes a new waiting match with the same players (or just `onlyUserIds`,
 * e.g. without someone who forfeited), the same bot persona and visibility.
 */
export async function createRematch(matchId: string, onlyUserIds?: string[]): Promise<string> {
  const allPlayers = await db
    .select({ userId: matchPlayersTable.userId, turnOrder: matchPlayersTable.turnOrder })
    .from(matchPlayersTable)
    .where(eq(matchPlayersTable.matchId, matchId))
    .orderBy(matchPlayersTable.turnOrder);
  const players = onlyUserIds ? allPlayers.filter((p) => onlyUserIds.includes(p.userId)) : allPlayers;

  if (players.length === 0) throw new Error("No players found for match");

  const [oldMatch] = await db
    .select({ botPersona: matchesTable.botPersona, visibility: matchesTable.visibility })
    .from(matchesTable)
    .where(eq(matchesTable.id, matchId));

  const hostUserId = players[0]!.userId;
  const inviteCode = generateInviteCode();

  const [newMatch] = await db
    .insert(matchesTable)
    // Rematches keep the same bot persona the player originally chose.
    // A rematch of a Quick Play match stays a "quick" match for stats.
    .values({
      createdBy: hostUserId,
      inviteCode,
      botPersona: oldMatch?.botPersona ?? null,
      visibility: oldMatch?.visibility ?? "private",
    })
    .returning();
  if (!newMatch) throw new Error("Failed to create rematch");

  await db.insert(matchPlayersTable).values(
    players.map((p, i) => ({
      matchId: newMatch.id,
      userId: p.userId,
      turnOrder: i,
    })),
  );

  return newMatch.id;
}

export async function getActiveMatchForUser(userId: string): Promise<string | null> {
  const rows = await db
    .select({ matchId: matchPlayersTable.matchId })
    .from(matchPlayersTable)
    .innerJoin(matchesTable, eq(matchPlayersTable.matchId, matchesTable.id))
    .where(
      and(
        eq(matchPlayersTable.userId, userId),
        eq(matchesTable.status, "in_progress"),
        // A player who forfeited out of a game that plays on is done with it.
        isNull(matchPlayersTable.result),
      ),
    )
    .limit(1);
  return rows[0]?.matchId ?? null;
}

export async function getOpenMatchesForUser(
  userId: string,
): Promise<{
  matchId: string;
  inviteCode: string;
  status: string;
  visibility: string;
  playerCount: number;
  playerNames: string[];
}[]> {
  const rows = await db
    .select({
      matchId: matchesTable.id,
      inviteCode: matchesTable.inviteCode,
      status: matchesTable.status,
      visibility: matchesTable.visibility,
    })
    .from(matchPlayersTable)
    .innerJoin(matchesTable, eq(matchPlayersTable.matchId, matchesTable.id))
    .where(
      and(
        eq(matchPlayersTable.userId, userId),
        or(eq(matchesTable.status, "waiting"), eq(matchesTable.status, "in_progress")),
        isNull(matchPlayersTable.result),
      ),
    );

  if (rows.length === 0) return [];

  const matchIds = rows.map((r) => r.matchId);
  const playerRows = await db
    .select({
      matchId: matchPlayersTable.matchId,
      displayName: usersTable.displayName,
    })
    .from(matchPlayersTable)
    .innerJoin(usersTable, eq(matchPlayersTable.userId, usersTable.id))
    .where(inArray(matchPlayersTable.matchId, matchIds));

  const playersByMatch = new Map<string, string[]>();
  for (const row of playerRows) {
    const names = playersByMatch.get(row.matchId) ?? [];
    names.push(row.displayName);
    playersByMatch.set(row.matchId, names);
  }

  return rows.map((r) => ({
    matchId: r.matchId,
    inviteCode: r.inviteCode,
    status: r.status,
    visibility: r.visibility,
    playerCount: playersByMatch.get(r.matchId)?.length ?? 1,
    playerNames: playersByMatch.get(r.matchId) ?? [],
  }));
}

export async function logAction(
  matchId: string,
  userId: string,
  action: GameAction,
  turnNumber: number,
  handsSnapshot?: Record<string, string[]>,
): Promise<void> {
  await db.insert(gameActionsLogTable).values({
    matchId,
    userId,
    actionType: action.type,
    payload: action as unknown as Record<string, unknown>,
    turnNumber,
    // Server-side audit trail only — never exposed through any client API.
    handsSnapshot: (handsSnapshot ?? null) as unknown as Record<string, unknown>,
  });
}
