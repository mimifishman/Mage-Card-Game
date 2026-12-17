/**
 * Quick Play matchmaking queue: 1v1, first come first served.
 *
 * The API server is a single process, so the queue lives in memory and every
 * change runs through one promise-chain lock (no two joins can grab the same
 * waiting player). A server restart empties the queue; searching clients see
 * "idle" on their next status poll and join again.
 *
 * A player stays queued while they are "present": they have a WebSocket open
 * that watches the queue, or they polled status recently. When the app closes
 * or goes to the background, the socket closes and they leave the queue, so
 * nobody is matched with a player who has gone away.
 *
 * Database and WebSocket calls are injected so this can be unit tested.
 */

export type QuickPlayStatus = (
  | { status: "idle" }
  | { status: "searching"; queuedAt: string }
  | { status: "matched"; matchId: string }
) & {
  /**
   * How many OTHER players are searching right now (status() only). The app
   * shows "a player is looking for a match - Join" when it is above 0. A
   * count only: never who is searching.
   */
  playersSearching?: number;
};

export interface QuickPlayDeps {
  /** Creates and starts a 1v1 match; returns its id. `first` waited longer. */
  createMatch(firstUserId: string, secondUserId: string): Promise<string>;
  /** Pushes a message to every open socket of a user. Must not throw. */
  notify(userId: string, payload: unknown): void;
  /** True while the user has a socket open that watches the queue. */
  isWatching(userId: string): boolean;
  now?: () => number;
}

interface QueueEntry {
  userId: string;
  queuedAt: number;
  lastSeen: number;
}

/** A queued player with no watching socket is dropped after this long without a status poll. */
export const STALE_ENTRY_MS = 20_000;
/** How long a match-found result is remembered for status polls and leave calls. */
export const MATCHED_MEMORY_MS = 2 * 60_000;
/** A join this soon after being matched is a repeat of the same request, not a new search. */
export const REPEAT_JOIN_MS = 10_000;

export class QuickPlayQueue {
  private queue: QueueEntry[] = [];
  private matched = new Map<string, { matchId: string; at: number }>();
  private chain: Promise<unknown> = Promise.resolve();
  private readonly now: () => number;

  constructor(private readonly deps: QuickPlayDeps) {
    this.now = deps.now ?? Date.now;
  }

  private locked<T>(fn: () => Promise<T> | T): Promise<T> {
    const next = this.chain.then(fn, fn);
    this.chain = next.catch(() => undefined);
    return next;
  }

  /** Joins the queue, or pairs with the longest-waiting present player. */
  join(userId: string): Promise<QuickPlayStatus> {
    return this.locked(async () => {
      const now = this.now();
      this.prune(now);

      const recent = this.matched.get(userId);
      if (recent && now - recent.at < REPEAT_JOIN_MS) {
        return { status: "matched" as const, matchId: recent.matchId };
      }
      this.matched.delete(userId);

      const existing = this.queue.find((e) => e.userId === userId);
      if (existing) {
        existing.lastSeen = now;
        return { status: "searching" as const, queuedAt: new Date(existing.queuedAt).toISOString() };
      }

      const opponentIdx = this.queue.findIndex((e) => e.userId !== userId);
      if (opponentIdx === -1) {
        this.queue.push({ userId, queuedAt: now, lastSeen: now });
        return { status: "searching" as const, queuedAt: new Date(now).toISOString() };
      }

      const [opponent] = this.queue.splice(opponentIdx, 1);
      let matchId: string;
      try {
        matchId = await this.deps.createMatch(opponent!.userId, userId);
      } catch (err) {
        // Put the waiting player back where they were; the joiner sees an error.
        this.queue.splice(opponentIdx, 0, opponent!);
        throw err;
      }

      const at = this.now();
      this.matched.set(opponent!.userId, { matchId, at });
      this.matched.set(userId, { matchId, at });
      const found = { type: "quick_match_found", matchId };
      this.deps.notify(opponent!.userId, found);
      this.deps.notify(userId, found);
      return { status: "matched" as const, matchId };
    });
  }

  /**
   * Leaves the queue. If a match was already found, returns it instead, so a
   * client that taps Cancel (or "Play the AI") at the same moment still lands
   * in the game its opponent is now waiting in.
   */
  leave(userId: string): Promise<QuickPlayStatus> {
    return this.locked(() => {
      this.queue = this.queue.filter((e) => e.userId !== userId);
      const recent = this.matched.get(userId);
      if (recent && this.now() - recent.at < MATCHED_MEMORY_MS) {
        this.matched.delete(userId);
        return { status: "matched" as const, matchId: recent.matchId };
      }
      this.matched.delete(userId);
      return { status: "idle" as const };
    });
  }

  /** Current status. Polling it keeps a queued player present. */
  status(userId: string): Promise<QuickPlayStatus> {
    return this.locked(() => {
      const now = this.now();
      const playersSearching = this.queue.filter(
        (e) => e.userId !== userId && this.isPresent(e, now),
      ).length;
      const recent = this.matched.get(userId);
      if (recent && now - recent.at < MATCHED_MEMORY_MS) {
        return { status: "matched" as const, matchId: recent.matchId, playersSearching };
      }
      const entry = this.queue.find((e) => e.userId === userId);
      if (entry) {
        entry.lastSeen = now;
        return {
          status: "searching" as const,
          queuedAt: new Date(entry.queuedAt).toISOString(),
          playersSearching,
        };
      }
      return { status: "idle" as const, playersSearching };
    });
  }

  /** Called when a user's last queue-watching socket closes. */
  socketClosed(userId: string): Promise<void> {
    return this.locked(() => {
      this.queue = this.queue.filter((e) => e.userId !== userId);
    });
  }

  /** Called when a queue-watching socket opens; refreshes presence. */
  socketOpened(userId: string): Promise<void> {
    return this.locked(() => {
      const entry = this.queue.find((e) => e.userId === userId);
      if (entry) entry.lastSeen = this.now();
    });
  }

  /**
   * Forgets a found match once it has finished, so a player who searches
   * again right after a game is never sent back to that old game.
   */
  forgetMatch(matchId: string): Promise<void> {
    return this.locked(() => {
      for (const [userId, m] of this.matched) {
        if (m.matchId === matchId) this.matched.delete(userId);
      }
    });
  }

  /** Number of players waiting (for logs and tests). */
  size(): number {
    return this.queue.length;
  }

  private isPresent(e: QueueEntry, now: number): boolean {
    return this.deps.isWatching(e.userId) || now - e.lastSeen < STALE_ENTRY_MS;
  }

  private prune(now: number): void {
    this.queue = this.queue.filter((e) => this.isPresent(e, now));
    for (const [userId, m] of this.matched) {
      if (now - m.at >= MATCHED_MEMORY_MS) this.matched.delete(userId);
    }
  }
}
