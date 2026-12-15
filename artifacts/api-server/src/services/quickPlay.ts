import { QuickPlayQueue } from "./quickPlayQueue";
import { createQuickMatch, finishMatch } from "../repositories/matchRepository";
import { initializeAndStartMatch } from "./matchStart";
import { hasQueueWatcher, sendToUserSockets, setQueueWatchListener } from "../ws/manager";
import { logger } from "../lib/logger";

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
    // Tell the fresh socket where things stand (it may have missed a match).
    void quickPlayQueue.status(userId).then((status) => {
      sendToUserSockets(userId, { type: "queue_status", ...status });
    });
  },
  closed(userId) {
    void quickPlayQueue.socketClosed(userId);
  },
});
