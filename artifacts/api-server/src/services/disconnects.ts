import { getMatchWithPlayers, loadEngineState } from "../repositories/matchRepository";
import { isBotProviderId } from "../repositories/botRepository";
import { broadcastToMatch, getConnectedUserIds, setMatchPresenceListener } from "../ws/manager";
import { onMatchFinished } from "../lib/matchEvents";
import { logger } from "../lib/logger";
import { forfeitPlayer } from "./forfeit";

/**
 * Disconnect forfeits for public matches (Quick Play and open tables). When a
 * player's last connection to a match in progress drops, they get a grace
 * period to come back; if they don't, they forfeit (see services/forfeit.ts).
 * Friend and vs-AI matches are untouched.
 */
export const DEFAULT_DISCONNECT_GRACE_MS = 60_000;

export function disconnectGraceMs(): number {
  const raw = Number(process.env["DISCONNECT_GRACE_MS"]);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_DISCONNECT_GRACE_MS;
}

const pending = new Map<string, { timer: ReturnType<typeof setTimeout>; deadlineAt: number }>();
const keyOf = (matchId: string, userId: string) => `${matchId}:${userId}`;

/** Players currently disconnected from a match, with when they forfeit. */
export function disconnectedPlayers(matchId: string): { userId: string; deadlineAt: number }[] {
  const out: { userId: string; deadlineAt: number }[] = [];
  for (const [key, entry] of pending) {
    const [mid, uid] = key.split(":");
    if (mid === matchId && uid) out.push({ userId: uid, deadlineAt: entry.deadlineAt });
  }
  return out;
}

async function isTimedPlayer(matchId: string, userId: string): Promise<boolean> {
  const [data, state] = await Promise.all([getMatchWithPlayers(matchId), loadEngineState(matchId)]);
  if (!data || data.match.status !== "in_progress" || data.match.visibility === "private") return false;
  const row = data.players.find((p) => p.userId === userId);
  if (!row || isBotProviderId(row.providerUserId)) return false;
  return !!state?.players[userId] && !state.players[userId]!.isEliminated;
}

export async function playerLeft(matchId: string, userId: string): Promise<void> {
  if (pending.has(keyOf(matchId, userId))) return;
  if (!(await isTimedPlayer(matchId, userId))) return;
  // They may have reconnected while we were checking.
  if (getConnectedUserIds(matchId).includes(userId)) return;
  if (pending.has(keyOf(matchId, userId))) return;

  const graceMs = disconnectGraceMs();
  const deadlineAt = Date.now() + graceMs;
  const timer = setTimeout(() => {
    pending.delete(keyOf(matchId, userId));
    if (getConnectedUserIds(matchId).includes(userId)) return;
    forfeitPlayer(matchId, userId, "disconnect").catch((err) => {
      logger.error({ err, matchId, userId }, "Disconnect forfeit failed");
    });
  }, graceMs);
  timer.unref?.();
  pending.set(keyOf(matchId, userId), { timer, deadlineAt });
  logger.info({ matchId, userId, graceMs }, "Player disconnected from public match");
  broadcastToMatch(matchId, {
    type: "player_disconnected",
    matchId,
    userId,
    graceMs,
    remainingMs: graceMs,
  });
}

export function playerJoined(matchId: string, userId: string): void {
  const entry = pending.get(keyOf(matchId, userId));
  if (!entry) return;
  clearTimeout(entry.timer);
  pending.delete(keyOf(matchId, userId));
  logger.info({ matchId, userId }, "Player reconnected to public match");
  broadcastToMatch(matchId, { type: "player_reconnected", matchId, userId });
}

function clearMatch(matchId: string): void {
  for (const [key, entry] of pending) {
    if (key.startsWith(`${matchId}:`)) {
      clearTimeout(entry.timer);
      pending.delete(key);
    }
  }
}

setMatchPresenceListener({
  joined: playerJoined,
  left(matchId, userId) {
    playerLeft(matchId, userId).catch((err) => {
      logger.warn({ err, matchId, userId }, "Disconnect tracking failed");
    });
  },
});

onMatchFinished(clearMatch);
