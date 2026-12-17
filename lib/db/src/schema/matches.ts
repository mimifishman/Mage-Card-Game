import { pgTable, varchar, timestamp, integer, boolean, jsonb, text, pgEnum } from "drizzle-orm/pg-core";
import { usersTable } from "./auth";

export const matchStatusEnum = pgEnum("match_status", [
  "waiting",
  "in_progress",
  "finished",
]);

/**
 * How a match was made. "private" is the friend/invite-code match (and vs-AI);
 * "quick" is a 1v1 paired by the Quick Play queue; "open" is reserved for the
 * open lobby list. Lets stats and lobby lists tell match types apart.
 */
export const matchVisibilityEnum = pgEnum("match_visibility", [
  "private",
  "quick",
  "open",
]);

/**
 * A player's outcome in a finished match. "forfeit" means the player left
 * (abandoned) a match that then went to an opponent; "no_result" means the
 * match ended with no winner (a friend match abandoned mid-game).
 */
export const matchResultEnum = pgEnum("match_result", [
  "win",
  "loss",
  "forfeit",
  "no_result",
]);

export const matchesTable = pgTable("matches", {
  id: varchar("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID()),
  status: matchStatusEnum("status").notNull().default("waiting"),
  inviteCode: varchar("invite_code", { length: 8 }).notNull().unique(),
  createdBy: varchar("created_by")
    .notNull()
    .references(() => usersTable.id),
  currentTurnPlayerId: varchar("current_turn_player_id").references(
    () => usersTable.id,
  ),
  turnNumber: integer("turn_number").notNull().default(0),
  winnerUserId: varchar("winner_user_id").references(() => usersTable.id),
  botPersona: varchar("bot_persona", { length: 32 }),
  visibility: matchVisibilityEnum("visibility").notNull().default("private"),
  /**
   * Why a finished match ended: "win", "abandon" (a player tapped Leave),
   * "timeout" (ran out of turn time twice) or "disconnect" (didn't come back
   * in time). Null for matches finished before this column existed.
   */
  endReason: varchar("end_reason", { length: 16 }),
  /** Seats at the table (2-4), chosen by the host. Null = 4 (older matches). */
  seats: integer("seats"),
  startedAt: timestamp("started_at", { withTimezone: true }),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const matchPlayersTable = pgTable("match_players", {
  id: varchar("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID()),
  matchId: varchar("match_id")
    .notNull()
    .references(() => matchesTable.id),
  userId: varchar("user_id")
    .notNull()
    .references(() => usersTable.id),
  turnOrder: integer("turn_order").notNull(),
  life: integer("life").notNull().default(20),
  isEliminated: boolean("is_eliminated").notNull().default(false),
  /** Set once, when a started match finishes. Null while playing or if it never started. */
  result: matchResultEnum("result"),
  joinedAt: timestamp("joined_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const gameStateTable = pgTable("game_state", {
  id: varchar("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID()),
  matchId: varchar("match_id")
    .notNull()
    .unique()
    .references(() => matchesTable.id),
  deck: jsonb("deck").notNull().default([]),
  mine: jsonb("mine").notNull().default([]),
  abyss: jsonb("abyss").notNull().default([]),
  handByPlayer: jsonb("hand_by_player").notNull().default({}),
  courtByPlayer: jsonb("court_by_player").notNull().default({}),
  fullState: jsonb("full_state"),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const gameActionsLogTable = pgTable("game_actions_log", {
  id: varchar("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID()),
  matchId: varchar("match_id")
    .notNull()
    .references(() => matchesTable.id),
  userId: varchar("user_id")
    .notNull()
    .references(() => usersTable.id),
  actionType: text("action_type").notNull(),
  payload: jsonb("payload").notNull().default({}),
  turnNumber: integer("turn_number").notNull(),
  handsSnapshot: jsonb("hands_snapshot"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export type MatchVisibility = (typeof matchVisibilityEnum.enumValues)[number];
export type MatchResult = (typeof matchResultEnum.enumValues)[number];
export type Match = typeof matchesTable.$inferSelect;
export type InsertMatch = typeof matchesTable.$inferInsert;
export type MatchPlayer = typeof matchPlayersTable.$inferSelect;
export type InsertMatchPlayer = typeof matchPlayersTable.$inferInsert;
export type GameState = typeof gameStateTable.$inferSelect;
export type InsertGameState = typeof gameStateTable.$inferInsert;
export type GameActionLog = typeof gameActionsLogTable.$inferSelect;
export type InsertGameActionLog = typeof gameActionsLogTable.$inferInsert;
