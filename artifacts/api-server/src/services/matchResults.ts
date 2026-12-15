import type { MatchResult } from "@workspace/db/schema";

/**
 * Works out each player's recorded result when a started match finishes.
 *
 * - With a winner: the winner gets "win", the player who forfeited (left the
 *   match, which handed it to an opponent) gets "forfeit", everyone else "loss".
 * - With no winner: the player who ended it (if any) gets "forfeit", everyone
 *   else "no_result", so ending a friend match never counts as anyone's loss.
 *
 * Pure so it can be tested without a database; matchRepository.finishMatch and
 * account deletion write what it returns.
 */
export function planMatchResults(
  playerIds: string[],
  winnerUserId: string | null,
  forfeitUserId?: string | null,
): Record<string, MatchResult> {
  const results: Record<string, MatchResult> = {};
  for (const id of playerIds) {
    if (winnerUserId && id === winnerUserId) results[id] = "win";
    else if (forfeitUserId && id === forfeitUserId) results[id] = "forfeit";
    else results[id] = winnerUserId ? "loss" : "no_result";
  }
  return results;
}
