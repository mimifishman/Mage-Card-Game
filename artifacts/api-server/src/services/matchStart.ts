import {
  getMatchWithPlayers,
  getMatchPlayerOrder,
  startMatch,
  saveEngineState,
  finishMatch,
  logAction,
} from "../repositories/matchRepository";
import {
  createInitialGameState,
  determineFirstPlayer,
  dealInitialHands,
  isGameOver,
  getWinner,
} from "../game";
import type { GameState, Result } from "../game/types";
import { err, ok } from "../game/types";
import type { GameAction } from "../game/actions";
import { broadcastViews } from "../game/serializer";
import { sendToUser } from "../ws/manager";
import { isBotProviderId } from "../repositories/botRepository";
import { startTurnClock, syncTurnClock, turnClockDurationMs } from "../game/turnClock";
import { armTurnClock } from "./turnClockTimers";

/**
 * Builds the initial engine state for a match and marks it started. Performs
 * NO authorization — host-only / player-count checks belong to the caller
 * (the /start route enforces them for multiplayer; the vs-AI creation path is
 * inherently host-initiated).
 */
export async function initializeAndStartMatch(matchId: string): Promise<Result<GameState>> {
  const data = await getMatchWithPlayers(matchId);
  if (!data) return err("Match not found");

  const playerIds = await getMatchPlayerOrder(matchId);
  const displayNames: Record<string, string> = {};
  for (const p of data.players) {
    displayNames[p.userId] = p.displayName;
  }

  const stateResult = createInitialGameState(matchId, playerIds, displayNames);
  if (!stateResult.ok) return stateResult;

  const withFirst = determineFirstPlayer(stateResult.value);
  if (!withFirst.ok) return withFirst;

  const withHands = dealInitialHands(withFirst.value);
  if (!withHands.ok) return withHands;

  const botIds = data.players
    .filter((p) => isBotProviderId(p.providerUserId))
    .map((p) => p.userId);

  // Public matches (Quick Play, open tables) between people get a turn clock.
  // Friend and vs-AI matches keep today's untimed play.
  const timed = data.match.visibility !== "private" && botIds.length === 0;
  const engineState = timed
    ? startTurnClock(withHands.value, Date.now(), turnClockDurationMs())
    : withHands.value;
  await startMatch(matchId, engineState);
  armTurnClock(matchId, engineState);

  broadcastViews(
    engineState,
    playerIds,
    (uid, view) => {
      sendToUser(matchId, uid, { type: "game_started", state: view });
    },
    botIds,
  );

  return ok(engineState);
}

/**
 * Shared post-action tail used by both the human action route and the bot
 * runner: persist the new state, log the action, finish the match when it's
 * over, and push per-player views over WebSocket. Also keeps the turn clock
 * (public matches) in step. Returns the saved state, and the winner's user id
 * when the game ended (null = no winner recorded), undefined otherwise.
 */
export async function applyResultAndBroadcast(
  matchId: string,
  actorUserId: string,
  action: GameAction,
  actionState: GameState,
  revealHandsFor?: string[],
  opts: { timedOut?: boolean } = {},
): Promise<{ winner: string | null | undefined; state: GameState }> {
  const newState = syncTurnClock(actionState, Date.now(), {
    actorId: actorUserId,
    timedOut: opts.timedOut,
  });
  const playerIds = Object.keys(newState.players);

  // Every card involved in a resolved action is public information by the
  // time this broadcast happens (it landed in the mine/abyss/court), so the
  // raw action is safe to share — it lets clients narrate each step in the
  // match log instead of guessing from state diffs.
  const lastAction = { actorUserId, action };

  // Server-side audit trail: every logged action carries a snapshot of all
  // players' hands as of this action resolving. Never sent to clients.
  const handsSnapshot = Object.fromEntries(
    Object.entries(newState.players).map(([id, p]) => [id, p.hand]),
  );

  if (isGameOver(newState)) {
    const winner = getWinner(newState);
    await Promise.all([
      saveEngineState(matchId, newState).then(async () => {
        if (winner) await finishMatch(matchId, winner);
      }),
      logAction(matchId, actorUserId, action, newState.turnNumber, handsSnapshot),
    ]);

    broadcastViews(
      newState,
      playerIds,
      (uid, view) => {
        sendToUser(matchId, uid, {
          type: "game_over",
          state: view,
          winnerUserId: winner ?? null,
          lastAction,
        });
      },
      revealHandsFor,
    );
    armTurnClock(matchId, newState); // clears it: the game is over

    return { winner: winner ?? null, state: newState };
  }

  await Promise.all([
    saveEngineState(matchId, newState),
    logAction(matchId, actorUserId, action, newState.turnNumber, handsSnapshot),
  ]);

  broadcastViews(
    newState,
    playerIds,
    (uid, view) => {
      sendToUser(matchId, uid, { type: "state_update", state: view, lastAction });
    },
    revealHandsFor,
  );
  armTurnClock(matchId, newState);

  return { winner: undefined, state: newState };
}
