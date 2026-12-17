/** Helpers for the open lobby (Browse tables). */

/** "just now", "1 min", "12 min". */
export function formatWaiting(ms: number): string {
  const min = Math.floor(Math.max(0, ms) / 60_000);
  return min < 1 ? "just now" : `${min} min`;
}

/** "2 of 4 seats taken". */
export function seatsLabel(taken: number, seats: number): string {
  return `${taken} of ${seats} seats taken`;
}

export interface TableLike {
  matchId: string;
  hostUserId: string;
  players: { userId: string }[];
  playerCount: number;
  seats: number;
}

/** What the viewer can do with a listed table. */
export function tableAction(table: TableLike, myId: string | undefined): "open" | "join" | "full" {
  if (myId && table.players.some((p) => p.userId === myId)) return "open";
  return table.playerCount >= table.seats ? "full" : "join";
}
