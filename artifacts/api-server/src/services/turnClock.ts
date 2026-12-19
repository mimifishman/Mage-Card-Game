import { db, matchesTable } from "@workspace/db";
import { and, eq, ne } from "drizzle-orm";
import {
  getMatchWithPlayers,
  loadEngineState,
  saveEngineState,
} from "../repositories/matchRepository";
import { isBotProviderId } from "../repositories/botRepository";
import { dispatchAction, getTurnHolderId } from "../game/dispatcher";
import { fallbackAction } from "../game/bot";
import { isGameOver } from "../game";
import {
  MAX_MISSED_TURNS,
  isClockExpired,
  recordMiss,
  syncTurnClock,
} from "../game/turnClock";
import type { GameState } from "../game/types";
import { withMatchLock } from "../lib/matchLock";
import { logger } from "../lib/logger";
import { broadcastToMatch } from "../ws/manager";
import { applyResultAndBroadcast } from "./matchStart";
import { armTurnClock, setTurnClockHandler } from "./turnClockTimers";
import { forfeitPlayerLocked } from "./forfeit";

/** A full turn is well under this many forced moves; a guard against loops. */
const MAX_FORCED_ACTIONS = 30;

/**
 * Runs when a timed match's deadline passes. The holder gets a miss; on their
 * second miss in a row they forfeit. Otherwise the server plays the same safe
 * moves the AI falls back to (end the turn, pass the block or duel, accept
 * the Club, discard the lowest card) until priority leaves them.
 */
export async function handleTurnDeadline(matchId: string): Promise<void> {
  await withMatchLock(matchId, async () => {
    const [data, loaded] = await Promise.all([getMatchWithPlayers(matchId), loadEngineState(matchId)]);
    if (!data || data.match.status !== "in_progress" || !loaded?.turnClock) return;
    if (isGameOver(loaded)) return;

    const now = Date.now();
    if (!isClockExpired(loaded, now)) {
      // Stale timer (the clock moved on since it was armed).
      armTurnClock(matchId, loaded);
      return;
    }

    const holderId = loaded.turnClock.holderId;
    const holderRow = data.players.find((p) => p.userId === holderId);
    if (!holderRow || isBotProviderId(holderRow.providerUserId) || loaded.players[holderId]?.isEliminated) {
      // Nobody to time out (shouldn't happen): just restart the clock.
      await restartClock(matchId, loaded);
      return;
    }

    const { state: withMiss, misses } = recordMiss(loaded, holderId);
    logger.info({ matchId, userId: holderId, misses, phase: loaded.phase }, "Turn clock ran out");
    broadcastToMatch(matchId, {
      type: "turn_timeout",
      matchId,
      userId: holderId,
      misses,
      maxMisses: MAX_MISSED_TURNS,
    });

    if (misses >= MAX_MISSED_TURNS) {
      // Persist the count first so the forfeit sees it, then forfeit.
      await saveEngineState(matchId, withMiss);
      await forfeitPlayerLocked(matchId, holderId, "timeout");
      return;
    }

    const bots = data.players.filter((p) => isBotProviderId(p.providerUserId)).map((p) => p.userId);
    const startTurn = withMiss.turnNumber;
    let current: GameState = withMiss;
    let acted = false;
    for (let i = 0; i < MAX_FORCED_ACTIONS; i++) {
      if (isGameOver(current)) break;
      if (current.turnNumber !== startTurn || getTurnHolderId(current) !== holderId) break;
      const action = fallbackAction(current, holderId);
      const result = dispatchAction(current, holderId, action);
      if (!result.ok) {
        logger.error(
          { matchId, userId: holderId, action, phase: current.phase, error: result.error },
          "Turn clock: forced move rejected",
        );
        break;
      }
      const applied = await applyResultAndBroadcast(matchId, holderId, action, result.value, bots, {
        timedOut: true,
      });
      current = applied.state;
      acted = true;
      if (applied.winner !== undefined) return;
    }

    // If priority never moved (no legal forced move), give a fresh deadline
    // rather than firing again at once.
    if (!acted || (current.turnNumber === startTurn && getTurnHolderId(current) === holderId)) {
      await restartClock(matchId, current);
    }
  });
}

async function restartClock(matchId: string, state: GameState): Promise<void> {
  const next = syncTurnClock(state, Date.now(), { forceRestart: true });
  await saveEngineState(matchId, next);
  armTurnClock(matchId, next);
}

/**
 * After a server restart every timer is gone. Give each timed match in
 * progress a fresh deadline (players also lost their connection, so the time
 * they had left would be unfair) and re-arm it.
 */
export async function resumeTurnClocks(): Promise<number> {
  const rows = await db
    .select({ id: matchesTable.id })
    .from(matchesTable)
    .where(and(eq(matchesTable.status, "in_progress"), ne(matchesTable.visibility, "private")));
  let resumed = 0;
  for (const { id } of rows) {
    await withMatchLock(id, async () => {
      const state = await loadEngineState(id);
      if (!state?.turnClock || isGameOver(state)) return;
      await restartClock(id, state);
      resumed++;
    });
  }
  if (resumed > 0) logger.info({ resumed }, "Resumed turn clocks after restart");
  return resumed;
}

setTurnClockHandler(handleTurnDeadline);
