import {
  finishMatch,
  getMatchWithPlayers,
  loadEngineState,
  saveEngineState,
  setPlayerResult,
} from "../repositories/matchRepository";
import { forfeitPlayer as forfeitInEngine, isGameOver } from "../game";
import { syncTurnClock } from "../game/turnClock";
import { broadcastViews } from "../game/serializer";
import { sendToUser } from "../ws/manager";
import { withMatchLock } from "../lib/matchLock";
import { logger } from "../lib/logger";
import { armTurnClock } from "./turnClockTimers";

/** Why a player forfeited: out of time, gone too long, or tapped Leave. */
export type ForfeitReason = "timeout" | "disconnect" | "abandon";

/**
 * Forfeits a player who ran out of turn time twice in a row, stayed
 * disconnected too long, or left a public game.
 *
 * - If that leaves one player standing (any 1v1), the match ends with NO
 *   winner, the same as tapping Leave: the forfeiter's record shows a
 *   forfeit, everyone else no result.
 * - In a 3-4 player game the forfeiter drops out and the others play on
 *   (Mimi, Dec 15). Their result is recorded now; the rest are recorded when
 *   the game ends.
 *
 * Returns true if the player was forfeited.
 */
export function forfeitPlayer(matchId: string, userId: string, reason: ForfeitReason): Promise<boolean> {
  return withMatchLock(matchId, () => forfeitPlayerLocked(matchId, userId, reason));
}

/** Same as forfeitPlayer, for callers already holding the match lock. */
export async function forfeitPlayerLocked(
  matchId: string,
  userId: string,
  reason: ForfeitReason,
): Promise<boolean> {
  const [data, state] = await Promise.all([getMatchWithPlayers(matchId), loadEngineState(matchId)]);
  if (!data || data.match.status !== "in_progress" || !state) return false;
  const player = state.players[userId];
  if (!player || player.isEliminated) return false;

  const standing = state.turnOrder.filter((id) => !state.players[id]?.isEliminated);
  const playerIds = data.players.map((p) => p.userId);
  const notice = { type: "player_forfeited", matchId, userId, reason };

  if (standing.length <= 2) {
    const finished = await finishMatch(matchId, null, { forfeitUserId: userId, reason });
    if (!finished) return false;
    logger.info({ matchId, userId, reason }, "Player forfeited; match ended with no winner");
    for (const pid of playerIds) {
      sendToUser(matchId, pid, notice);
      sendToUser(matchId, pid, {
        type: "game_over",
        winnerUserId: null,
        state: null,
        reason,
        forfeitUserId: userId,
      });
    }
    return true;
  }

  // 3-4 players: drop them out and play on.
  const newState = syncTurnClock(forfeitInEngine(state, userId), Date.now());
  await saveEngineState(matchId, newState);
  await setPlayerResult(matchId, userId, "forfeit");
  logger.info({ matchId, userId, reason }, "Player forfeited; game plays on");

  for (const pid of playerIds) sendToUser(matchId, pid, notice);
  // The forfeiter is done: send them to the results screen.
  sendToUser(matchId, userId, {
    type: "game_over",
    winnerUserId: null,
    state: null,
    reason,
    forfeitUserId: userId,
  });
  const others = playerIds.filter((pid) => pid !== userId);
  broadcastViews(newState, others, (uid, view) => {
    sendToUser(matchId, uid, { type: "state_update", state: view });
  });

  // Can't happen with 3+ standing before, but never leave a decided game open.
  if (isGameOver(newState)) {
    await finishMatch(matchId, null, { reason });
  }
  armTurnClock(matchId, newState);
  return true;
}
