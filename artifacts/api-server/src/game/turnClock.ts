import type { GameState, TurnClock } from "./types";
import { getTurnHolderId } from "./dispatcher";
import { isGameOver } from "./turn";

/**
 * Turn clock for public matches (Quick Play and open tables). Pure: the
 * server's timer service (services/turnClock.ts) calls these and acts on the
 * result. Friend and vs-AI matches never get a clock.
 *
 * The clock follows whoever holds priority (getTurnHolderId): the active
 * player on their turn, a defender choosing blocks, a duel side, a player
 * answering a Club. Each of those gets the full duration, and the deadline
 * restarts only when the holder or the turn number changes, so a player
 * cannot stall by making small moves.
 */

/** 90 seconds per scope doc. Overridable for local test runs. */
export const DEFAULT_TURN_CLOCK_MS = 90_000;
/** Missing this many turns in a row forfeits the player. */
export const MAX_MISSED_TURNS = 2;

export function turnClockDurationMs(): number {
  const raw = Number(process.env["TURN_CLOCK_MS"]);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_TURN_CLOCK_MS;
}

/** Puts a fresh clock on a match that is just starting. */
export function startTurnClock(state: GameState, now: number, durationMs: number): GameState {
  const holderId = getTurnHolderId(state) ?? state.activePlayerId;
  const clock: TurnClock = {
    holderId,
    turnNumber: state.turnNumber,
    startedAt: now,
    deadlineAt: now + durationMs,
    durationMs,
    misses: {},
  };
  return { ...state, turnClock: clock };
}

export interface SyncOptions {
  /** The player whose action produced this state. */
  actorId?: string;
  /** True when the server acted for the player because their time ran out. */
  timedOut?: boolean;
  /** Restart the deadline even if the holder did not change. */
  forceRestart?: boolean;
}

/**
 * Brings the clock in line with a new state: resets the actor's miss count
 * when they acted themselves, and restarts the deadline when priority moved
 * to someone else or a new turn began. No-op for matches without a clock.
 */
export function syncTurnClock(state: GameState, now: number, opts: SyncOptions = {}): GameState {
  const clock = state.turnClock;
  if (!clock) return state;

  let misses = clock.misses;
  if (opts.actorId && !opts.timedOut && (misses[opts.actorId] ?? 0) > 0) {
    misses = { ...misses, [opts.actorId]: 0 };
  }

  if (isGameOver(state)) {
    return { ...state, turnClock: { ...clock, misses, deadlineAt: 0 } };
  }

  const holderId = getTurnHolderId(state) ?? state.activePlayerId;
  const changed = holderId !== clock.holderId || state.turnNumber !== clock.turnNumber;
  if (!changed && !opts.forceRestart && clock.deadlineAt > 0) {
    return misses === clock.misses ? state : { ...state, turnClock: { ...clock, misses } };
  }

  return {
    ...state,
    turnClock: {
      ...clock,
      misses,
      holderId,
      turnNumber: state.turnNumber,
      startedAt: now,
      deadlineAt: now + clock.durationMs,
    },
  };
}

/** Records one more timeout for the player; returns the new state and their count. */
export function recordMiss(state: GameState, playerId: string): { state: GameState; misses: number } {
  const clock = state.turnClock;
  if (!clock) return { state, misses: 0 };
  const misses = (clock.misses[playerId] ?? 0) + 1;
  return {
    state: { ...state, turnClock: { ...clock, misses: { ...clock.misses, [playerId]: misses } } },
    misses,
  };
}

/** True when the clock's deadline has passed. */
export function isClockExpired(state: GameState, now: number): boolean {
  const clock = state.turnClock;
  return !!clock && clock.deadlineAt > 0 && now >= clock.deadlineAt;
}
