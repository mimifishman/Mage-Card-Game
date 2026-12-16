import { QuickPlayQueue } from "./quickPlayQueue";
import { createQuickMatch, finishMatch } from "../repositories/matchRepository";
import { initializeAndStartMatch } from "./matchStart";
import { hasQueueWatcher, sendToUserSockets, setQueueWatchListener } from "../ws/manager";
import { logger } from "../lib/logger";
import { onMatchFinished } from "../lib/matchEvents";

/** The server's one Quick Play queue, wired to Postgres and the WebSocket server. */
export const quickPlayQueue = new QuickPlayQueue({
  async createMatch(firstUserId, secondUserId) {
    const match = await createQuickMatch(firstUserId, secondUserId);
    const started = await initializeAndStartMatch(match.id);
    if (!started.ok) {
      await finishMatch(match.id, null);
      throw new Error(`Failed to start quick match: ${started.error}`);
    }
    logger.info({ matchId: match.id, players: [firstUserId, secondUserId] }, "Quick Play match made");
    return match.id;
  },
  notify: (userId, payload) => sendToUserSockets(userId, payload),
  isWatching: hasQueueWatcher,
});

setQueueWatchListener({
  opened(userId) {
    void quickPlayQueue.socketOpened(userId);
    // Tell the fresh socket whether it is queued. Never "matched": the socket
    // opens while the app's join call is still in flight, so a match reported
    // here could be the player's previous game. Matches reach the app through
    // quick_match_found, the join answer, or the status poll.
    void quickPlayQueue.status(userId).then((status) => {
      if (status.status !== "matched") {
        const { playersSearching: _count, ...rest } = status;
        sendToUserSockets(userId, { type: "queue_status", ...rest });
      }
    });
  },
  closed(userId) {
    void quickPlayQueue.socketClosed(userId);
  },
});

// A finished match must never be offered again as "matched".
onMatchFinished((matchId) => {
  void quickPlayQueue.forgetMatch(matchId);
});
