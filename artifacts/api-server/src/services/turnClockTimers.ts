import type { GameState } from "../game/types";
import { onMatchFinished } from "../lib/matchEvents";
import { logger } from "../lib/logger";

/**
 * One timer per timed match, fired when the turn clock's deadline passes.
 * Kept apart from the timeout logic (services/turnClock.ts) so the code that
 * saves game state can arm timers without an import cycle. In memory only:
 * the server is one process, and resumeTurnClocks re-arms after a restart.
 */
type DeadlineHandler = (matchId: string) => Promise<void>;

const timers = new Map<string, ReturnType<typeof setTimeout>>();
let handler: DeadlineHandler | null = null;

/** Small margin so the deadline has surely passed when the timer fires. */
const FIRE_MARGIN_MS = 250;

export function setTurnClockHandler(h: DeadlineHandler | null): void {
  handler = h;
}

/** (Re)arms the match's timer for the state's deadline; clears it if there is none. */
export function armTurnClock(matchId: string, state: GameState): void {
  clearTurnClock(matchId);
  const deadlineAt = state.turnClock?.deadlineAt ?? 0;
  if (deadlineAt <= 0) return;
  const delay = Math.max(0, deadlineAt - Date.now()) + FIRE_MARGIN_MS;
  const timer = setTimeout(() => {
    timers.delete(matchId);
    if (!handler) return;
    handler(matchId).catch((err) => {
      logger.error({ err, matchId }, "Turn clock handler failed");
    });
  }, delay);
  timer.unref?.();
  timers.set(matchId, timer);
}

export function clearTurnClock(matchId: string): void {
  const timer = timers.get(matchId);
  if (timer) clearTimeout(timer);
  timers.delete(matchId);
}

/** Test/diagnostic helper. */
export function hasTurnClockTimer(matchId: string): boolean {
  return timers.has(matchId);
}

onMatchFinished((matchId) => clearTurnClock(matchId));
