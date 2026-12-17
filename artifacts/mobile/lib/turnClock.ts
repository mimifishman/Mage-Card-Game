/**
 * Turn clock helpers (public matches: Quick Play and open tables). The server
 * sends `remainingMs` with every state; we count down from when the state
 * arrived, so a phone whose clock is off still shows the right time.
 */

/** Seconds left at or under which the clock turns red. */
export const CLOCK_WARN_SECONDS = 15;

/** "1:30", "0:07". Never negative. */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

/** Local epoch ms when time runs out, from a view received at `receivedAt`. */
export function localDeadline(remainingMs: number, receivedAt: number): number {
  return receivedAt + Math.max(0, remainingMs);
}

export type EndReason = "win" | "abandon" | "timeout" | "disconnect";

/**
 * One line for the results screen explaining a match that ended with no
 * winner because someone forfeited. Null when there is nothing to explain.
 */
export function forfeitLine(
  reason: EndReason | string | null | undefined,
  forfeiterName: string | null,
  forfeiterIsMe: boolean,
): string | null {
  if (reason === "timeout") {
    return forfeiterIsMe
      ? "You ran out of time twice in a row, so you forfeited."
      : `${forfeiterName ?? "A player"} ran out of time twice in a row and forfeited.`;
  }
  if (reason === "disconnect") {
    return forfeiterIsMe
      ? "You were disconnected for too long, so you forfeited."
      : `${forfeiterName ?? "A player"} disconnected and didn't come back in time.`;
  }
  if (reason === "abandon") {
    return forfeiterIsMe ? "You left the match." : `${forfeiterName ?? "A player"} left the match.`;
  }
  return null;
}
