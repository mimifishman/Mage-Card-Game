import { WebSocketServer, WebSocket } from "ws";
import type { IncomingMessage } from "http";
import type { Server } from "http";
import { verifyToken } from "@clerk/backend";
import type { AuthSession } from "../auth";
import { db, usersTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { loadEngineState, isMatchPlayer, getActiveMatchForUser, getMatchWithPlayers } from "../repositories/matchRepository";
import { isBotProviderId } from "../repositories/botRepository";
import { buildPlayerView } from "../game/serializer";
import { logger } from "../lib/logger";

export interface WsClient {
  ws: WebSocket;
  userId: string;
  matchId: string | null;
  /** True for the Quick Play searching screen's socket (`/ws?queue=quick`). */
  watchesQueue: boolean;
  /** Epoch ms of the last protocol pong; 0 until the socket first answers one. */
  lastPongAt: number;
  /** True for the Browse tables screen's socket (`/ws?lobby=open`). */
  watchesLobby: boolean;
}

/**
 * Quick Play presence hooks. The matchmaking queue registers these so a player
 * leaves the queue as soon as their searching socket closes (app closed or
 * backgrounded). Kept as a hook to avoid an import cycle with the queue.
 */
export interface QueueWatchListener {
  opened(userId: string): void;
  /** The user's last queue-watching socket closed. */
  closed(userId: string): void;
}
let queueWatchListener: QueueWatchListener | null = null;

export function setQueueWatchListener(listener: QueueWatchListener | null): void {
  queueWatchListener = listener;
}

/**
 * Match presence hooks: when a player's last socket in a match room goes away,
 * and when they come back. The disconnect-forfeit service registers these.
 */
export interface MatchPresenceListener {
  joined(matchId: string, userId: string): void;
  left(matchId: string, userId: string): void;
}
const presenceListeners = new Set<MatchPresenceListener>();

export function addMatchPresenceListener(listener: MatchPresenceListener): () => void {
  presenceListeners.add(listener);
  return () => presenceListeners.delete(listener);
}

/**
 * Open-table lobby (`/ws?lobby=open`): the Browse tables screen's socket.
 * The open-tables service sends it the table list on open and on changes.
 */
let lobbyOpened: ((send: (payload: unknown) => void) => void) | null = null;
export function onLobbyWatcherOpened(cb: ((send: (payload: unknown) => void) => void) | null): void {
  lobbyOpened = cb;
}

const clients = new Map<WebSocket, WsClient>();
const matchRooms = new Map<string, Set<WebSocket>>();

/**
 * Application-level heartbeat. Without it the socket is silent whenever nobody
 * is acting, so a client cannot tell "quiet game" from "socket died" — and a
 * mobile socket can go half-open (app backgrounded, wifi↔cell handoff) without
 * ever closing. A steady tick makes silence meaningful, so the client can time
 * a dead socket out and fall back to polling instead of showing a frozen board.
 * A protocol-level ws.ping() would not do: React Native's WebSocket never
 * surfaces pong frames to JS.
 */
const HEARTBEAT_MS = envMs("WS_HEARTBEAT_MS", 10_000);
/** A socket that answered pings before but has been silent this long is dead. */
const DEAD_SOCKET_MS = envMs("WS_DEAD_SOCKET_MS", 35_000);

/** Timing knob, overridable for local end-to-end runs. */
function envMs(name: string, fallback: number): number {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw > 0 ? raw : fallback;
}

export function createWsServer(httpServer: Server): WebSocketServer {
  const wss = new WebSocketServer({
    server: httpServer,
    path: "/ws",
    handleProtocols: (protocols: Set<string>) => {
      for (const proto of protocols) {
        if (proto.startsWith("bearer-")) return proto;
      }
      return false;
    },
  });

  wss.on("connection", (ws: WebSocket, req: IncomingMessage) => {
    handleConnection(ws, req).catch((err) => {
      logger.warn({ err }, "WS connection error");
      ws.close(1011, "Internal error");
    });
  });

  const heartbeat = setInterval(() => {
    const frame = JSON.stringify({ type: "ping", at: Date.now() });
    const now = Date.now();
    for (const [ws, client] of clients) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      // A half-open mobile socket never closes on its own, so a player who
      // walked away would never count as disconnected. Phones' native
      // WebSocket layers answer protocol pings; once a socket has answered
      // one, stop trusting it when the answers stop.
      if (client.lastPongAt > 0 && now - client.lastPongAt > DEAD_SOCKET_MS) {
        ws.terminate();
        continue;
      }
      try {
        ws.send(frame);
        ws.ping();
      } catch {
        // A send failure means the socket is going away; its close handler cleans up.
      }
    }
  }, HEARTBEAT_MS);
  // Don't hold the process open just for the heartbeat.
  heartbeat.unref?.();
  wss.on("close", () => clearInterval(heartbeat));

  return wss;
}

async function handleConnection(ws: WebSocket, req: IncomingMessage): Promise<void> {
  const session = await resolveSession(req);
  if (!session) {
    ws.close(1008, "Unauthorized");
    return;
  }

  const urlParams = new URLSearchParams(req.url?.split("?")[1] ?? "");
  const client: WsClient = {
    ws,
    userId: session.internalUserId,
    matchId: null,
    watchesQueue: urlParams.get("queue") === "quick",
    lastPongAt: 0,
    watchesLobby: urlParams.get("lobby") === "open",
  };
  clients.set(ws, client);
  ws.on("pong", () => {
    client.lastPongAt = Date.now();
  });

  ws.on("message", (raw) => {
    handleMessage(ws, client, raw.toString()).catch((err) => {
      logger.warn({ err }, "WS message error");
    });
  });

  ws.on("close", () => {
    clients.delete(ws);
    if (client.matchId) {
      leaveRoom(ws, client.matchId, client.userId);
    }
    if (client.watchesQueue && !hasQueueWatcher(client.userId)) {
      queueWatchListener?.closed(client.userId);
    }
  });

  ws.send(JSON.stringify({ type: "connected", userId: session.internalUserId }));

  if (client.watchesQueue) {
    // The searching screen's socket: no match room, just queue events.
    queueWatchListener?.opened(client.userId);
    return;
  }

  if (client.watchesLobby) {
    lobbyOpened?.((payload) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(payload));
    });
    return;
  }

  const matchId = urlParams.get("matchId");
  if (matchId) {
    await authorizedJoinAndReconnect(ws, client, matchId);
  } else {
    await bootstrapActiveMatch(ws, client);
  }
}

async function resolveSession(req: IncomingMessage): Promise<AuthSession | null> {
  let token: string | undefined;

  const authHeader = req.headers["authorization"];
  if (authHeader?.startsWith("Bearer ")) {
    token = authHeader.slice(7);
  } else {
    const protocols = (req.headers["sec-websocket-protocol"] ?? "") as string;
    for (const proto of protocols.split(",").map((s) => s.trim())) {
      if (proto.startsWith("bearer-")) {
        token = proto.slice("bearer-".length);
        break;
      }
    }
  }

  if (!token) return null;

  try {
    const payload = await verifyToken(token, {
      secretKey: process.env.CLERK_SECRET_KEY!,
    });
    const clerkUserId = payload.sub;

    const [existing] = await db
      .select()
      .from(usersTable)
      .where(eq(usersTable.providerUserId, clerkUserId))
      .limit(1);

    if (existing) {
      return {
        providerUserId: existing.providerUserId,
        displayName: existing.displayName,
        internalUserId: existing.id,
      };
    }

    const displayName =
      (payload["username"] as string | undefined) ||
      (payload["email"] as string | undefined)?.split("@")[0] ||
      clerkUserId;

    const [user] = await db
      .insert(usersTable)
      .values({ providerUserId: clerkUserId, displayName })
      .returning();

    return {
      providerUserId: user.providerUserId,
      displayName: user.displayName,
      internalUserId: user.id,
    };
  } catch {
    return null;
  }
}

function joinRoom(ws: WebSocket, client: WsClient, matchId: string): void {
  // The socket may have closed while its membership check was in flight;
  // a closed socket must not be added (its close handler already ran).
  if (ws.readyState !== WebSocket.OPEN) return;
  if (client.matchId && client.matchId !== matchId) {
    leaveRoom(ws, client.matchId, client.userId);
  }
  client.matchId = matchId;
  if (!matchRooms.has(matchId)) {
    matchRooms.set(matchId, new Set());
  }
  matchRooms.get(matchId)!.add(ws);
  for (const listener of presenceListeners) {
    try {
      listener.joined(matchId, client.userId);
    } catch (err) {
      logger.warn({ err, matchId }, "Presence listener failed on join");
    }
  }
}

async function authorizedJoinAndReconnect(ws: WebSocket, client: WsClient, matchId: string): Promise<boolean> {
  const member = await isMatchPlayer(matchId, client.userId);
  if (!member) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "error", error: "Not a member of this match" }));
    }
    return false;
  }
  joinRoom(ws, client, matchId);
  await pushCurrentState(ws, client.userId, matchId);
  void wakeBotIfStuck(matchId);
  return true;
}

/**
 * Recovery: if the server restarted while the AI opponent held priority, no
 * human action can re-trigger the bot runner (it isn't the human's turn), so
 * a reconnect is the natural place to wake it. No-ops for bot-free matches
 * and when it isn't the bot's turn.
 */
async function wakeBotIfStuck(matchId: string): Promise<void> {
  try {
    const data = await getMatchWithPlayers(matchId);
    if (!data || data.match.status !== "in_progress") return;
    const botIds = data.players
      .filter((p) => isBotProviderId(p.providerUserId))
      .map((p) => p.userId);
    if (botIds.length === 0) return;
    const { kickBotRunner } = await import("../bot/runner");
    kickBotRunner(matchId, botIds);
  } catch (err) {
    logger.warn({ err, matchId }, "Failed to wake bot runner on reconnect");
  }
}

async function bootstrapActiveMatch(ws: WebSocket, client: WsClient): Promise<void> {
  try {
    const matchId = await getActiveMatchForUser(client.userId);
    if (matchId) {
      joinRoom(ws, client, matchId);
      await pushCurrentState(ws, client.userId, matchId);
    }
  } catch (err) {
    logger.warn({ err }, "Failed to bootstrap active match on reconnect");
  }
}

async function pushCurrentState(ws: WebSocket, userId: string, matchId: string): Promise<void> {
  try {
    const [engineState, data] = await Promise.all([
      loadEngineState(matchId),
      getMatchWithPlayers(matchId),
    ]);
    if (engineState && ws.readyState === WebSocket.OPEN) {
      const botIds = (data?.players ?? [])
        .filter((p) => isBotProviderId(p.providerUserId))
        .map((p) => p.userId);
      const view = buildPlayerView(engineState, userId, botIds);
      ws.send(JSON.stringify({ type: "reconnect_state", state: view }));
    } else if (!engineState && ws.readyState === WebSocket.OPEN) {
      // A match that hasn't started (waiting room): confirm the socket is in
      // the room, so the client knows it will hear joins, leaves and the start.
      ws.send(JSON.stringify({ type: "joined_match", matchId }));
    }
  } catch (err) {
    logger.warn({ err, matchId }, "Failed to send reconnect state");
  }
}

function leaveRoom(ws: WebSocket, matchId: string, userId: string): void {
  const room = matchRooms.get(matchId);
  if (room) {
    room.delete(ws);
    if (room.size === 0) matchRooms.delete(matchId);
  }
  if (!getConnectedUserIds(matchId).includes(userId)) {
    for (const listener of presenceListeners) {
      try {
        listener.left(matchId, userId);
      } catch (err) {
        logger.warn({ err, matchId }, "Presence listener failed on leave");
      }
    }
  }
}

async function handleMessage(ws: WebSocket, client: WsClient, raw: string): Promise<void> {
  let msg: unknown;
  try {
    msg = JSON.parse(raw);
  } catch {
    ws.send(JSON.stringify({ type: "error", error: "Invalid JSON" }));
    return;
  }

  if (typeof msg !== "object" || msg === null) return;
  const { type, matchId } = msg as Record<string, unknown>;

  if (type === "join_match" && typeof matchId === "string") {
    const success = await authorizedJoinAndReconnect(ws, client, matchId);
    if (success && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "joined_match", matchId }));
    }
  }
}

export function broadcastToMatch(matchId: string, payload: unknown): void {
  const room = matchRooms.get(matchId);
  if (!room) return;
  const data = JSON.stringify(payload);
  for (const ws of room) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(data);
    }
  }
}

export function sendToUser(matchId: string, userId: string, payload: unknown): void {
  const room = matchRooms.get(matchId);
  if (!room) return;
  const data = JSON.stringify(payload);
  for (const ws of room) {
    const client = clients.get(ws);
    if (client?.userId === userId && ws.readyState === WebSocket.OPEN) {
      ws.send(data);
    }
  }
}

export function getConnectedUserIds(matchId: string): string[] {
  const room = matchRooms.get(matchId);
  if (!room) return [];
  const ids: string[] = [];
  for (const ws of room) {
    const client = clients.get(ws);
    if (client && ws.readyState === WebSocket.OPEN) ids.push(client.userId);
  }
  return ids;
}

/** True while the user has an open socket watching the Quick Play queue. */
export function hasQueueWatcher(userId: string): boolean {
  for (const client of clients.values()) {
    if (client.userId === userId && client.watchesQueue && client.ws.readyState === WebSocket.OPEN) {
      return true;
    }
  }
  return false;
}

/** Sends to every open socket of a user, whatever match room it is in (or none). */
export function sendToUserSockets(userId: string, payload: unknown): void {
  const data = JSON.stringify(payload);
  for (const client of clients.values()) {
    if (client.userId === userId && client.ws.readyState === WebSocket.OPEN) {
      try {
        client.ws.send(data);
      } catch {
        // The close handler cleans up a dying socket.
      }
    }
  }
}

/** Sends to every open Browse tables socket. */
export function sendToLobbyWatchers(payload: unknown): void {
  const data = JSON.stringify(payload);
  for (const client of clients.values()) {
    if (client.watchesLobby && client.ws.readyState === WebSocket.OPEN) {
      try {
        client.ws.send(data);
      } catch {
        // The close handler cleans up a dying socket.
      }
    }
  }
}
