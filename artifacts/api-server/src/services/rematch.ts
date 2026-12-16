import { withMatchLock } from "../lib/matchLock";

/**
 * One rematch room per finished match.
 *
 * Both players can press "Rematch". Without this, each press made its own
 * room: one player waited in room A for a host who was playing in room B.
 * Now the first press makes the room and every later press for the same
 * finished match gets that same room back, as long as it is still open.
 *
 * In memory only: the server is a single process (see matchLock). After a
 * restart the next press simply makes a fresh room.
 */
const rematchOf = new Map<string, string>();

export type RematchDeps = {
  /** Make the new match (and start it for vs-AI). Returns its id. */
  create: () => Promise<string>;
  /** True while the match is still waiting or in progress. */
  isOpen: (matchId: string) => Promise<boolean>;
};

export function getOrCreateRematch(
  oldMatchId: string,
  deps: RematchDeps,
): Promise<{ matchId: string; created: boolean }> {
  // Serialize presses for the same finished match so two at once can't both create.
  return withMatchLock(`rematch:${oldMatchId}`, async () => {
    const existing = rematchOf.get(oldMatchId);
    if (existing && (await deps.isOpen(existing))) {
      return { matchId: existing, created: false };
    }
    const matchId = await deps.create();
    rematchOf.set(oldMatchId, matchId);
    return { matchId, created: true };
  });
}

/** Test helper. */
export function resetRematchesForTest(): void {
  rematchOf.clear();
}
