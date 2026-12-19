export type Suit = "H" | "S" | "D" | "C";
export type Rank =
  | "A"
  | "2"
  | "3"
  | "4"
  | "5"
  | "6"
  | "7"
  | "8"
  | "9"
  | "10"
  | "J"
  | "Q"
  | "K";
export type CardId = string;

export interface Card {
  id: CardId;
  suit: Suit | "JOKER";
  rank: Rank | "JOKER";
  isRoyal: boolean;
  isJoker: boolean;
  vaultCost: number;
  pipValue: number;
}

export interface RoyalInCourt {
  cardId: CardId;
  hasAttackedThisTurn: boolean;
  hasteLocked: boolean;
  damageTaken: number;
  buffAttack: number;
  buffHealth: number;
  attachedCards: CardId[];
}

export interface VaultState {
  tempBoost: number;
  spent: number;
  /**
   * Snapshot of the Mine's total taken when this player's turn last ended.
   * While it is set, the player's available Vault is frozen at this value
   * (plus/minus their own boosts and spends) so that other players adding to
   * the shared Mine does NOT raise their Vault until their own next turn.
   * The ACTIVE player leaves this undefined and uses the live Mine total, so
   * Diamonds they bank this turn benefit them immediately. It is cleared when
   * a player's turn begins (resetVaultForTurn) and re-set when their turn ends
   * (advanceTurn).
   */
  frozenMineTotal?: number;
}

export interface PlayerState {
  id: string;
  displayName: string;
  life: number;
  isEliminated: boolean;
  hand: CardId[];
  court: RoyalInCourt[];
  vault: VaultState;
  hasPlayedDiamondThisTurn: boolean;
  hasHadFirstTurn: boolean;
}

export interface AttackDeclaration {
  attackerPlayerId: string;
  attackerCardId: CardId;
  targetPlayerId: string;
  blockerCardIds?: CardId[];
  blockerDamageOrder?: CardId[];
  passed?: boolean;
}

export interface PendingClubDebuff {
  attackerPlayerId: string;
  clubCardId: CardId;
  targetPlayerId: string;
  /**
   * The Royal being debuffed. Absent when this is a lethal face-damage
   * response (faceDamage is set instead): a Club or Joker whose damage would
   * take the target to <= 0 opens the same respond_to_club window so the
   * defender can heal (or accept) before the killing blow lands. Non-lethal
   * face damage never opens a window and never sets this pending payload.
   */
  targetRoyalId?: CardId;
  /**
   * Set for a lethal face-damage response instead of targetRoyalId. Carries the
   * source card (a Club or Joker) and the damage to apply on confirm; the life
   * is not deducted until confirmClubResponse, so a heal played first reduces
   * or removes the shortfall.
   */
  faceDamage?: { sourceCardId: CardId; amount: number };
  defenderDiamondUsed?: boolean;
  returnPhase?: TurnPhase;
}

export interface DuelContext {
  attackerPlayerId: string;
  defenderPlayerId: string;
  duelAttackerPassed: boolean;
  duelBlockerPassed: boolean;
  attackerDiamondUsed: boolean;
  defenderDiamondUsed: boolean;
  resolvedPairAttackerIds?: CardId[];
  autoPassedPlayerIds?: string[];
  preResolvedUnblockedAttackerIds?: CardId[];
  immediateHits?: CombatPairOutcome[];
  /** Set once a duel_* phase state has actually been returned to clients for this duel. Absent = the duel is (so far) invisible to players. */
  duelPhaseShown?: boolean;
}

export interface CombatPairOutcome {
  attackerCardId: CardId;
  blockerCardIds: CardId[];
  attackerDestroyed: boolean;
  blockerDestroyed: boolean;
  directDamage: number;
  targetPlayerId: string;
}

export interface CombatSummary {
  pairs: CombatPairOutcome[];
  autoPassedPlayerIds?: string[];
  immediateHits?: CombatPairOutcome[];
  /** True when blocked pairs resolved without any duel phase ever being shown to clients (both sides auto-passed instantly). */
  autoResolved?: boolean;
}

/**
 * Attribution record for direct (non-combat) damage — a Club burned for face
 * damage or a Joker's 10-damage mode. Combat damage is already attributable
 * client-side via lastCombatSummary/duelContext, but these plays only show up
 * as a life delta, so clients need the source card to pick the right visual
 * effect. `seq` increases monotonically per match so clients can detect a new
 * hit without phase-transition gating (and even when the same card/target
 * repeats).
 */
export interface DirectHit {
  sourceCardId: CardId;
  targetPlayerId: string;
  amount: number;
  seq: number;
}

/**
 * Announcement record for a player elimination — life reached 0 and their
 * whole court was swept to the Abyss. Kept on state (like lastDirectHit) so
 * clients can show a clear "why did all those Royals vanish?" banner. `seq`
 * increases monotonically per match for client-side dedup across snapshots.
 */
export interface EliminationEvent {
  playerId: string;
  /** Every card (Royals + attachments) swept from their court to the Abyss. */
  sweptCardIds: CardId[];
  seq: number;
}

/**
 * One entry in the per-match feed of life-total changes. Every event that
 * changes a player's life (or eliminates them) appends one entry with the
 * amount and the resulting life, so clients can render a self-explanatory
 * log line for each hit — even when several land back-to-back. `seq`
 * increases monotonically per match so clients can dedup across snapshots
 * and never merge rapid consecutive events.
 */
export type LifeEventKind =
  | "club_damage"
  | "joker_damage"
  | "attack_damage"
  | "heal"
  | "elimination"
  /** A Royal was removed from a Court without dealing player damage — a Joker's
   *  destroy mode, or a Club whose debuff dropped it to 0 health. These take no
   *  life, so without an explicit event the Royal just vanishes with nothing in
   *  the log explaining why. */
  | "royal_destroyed";

export interface LifeEvent {
  seq: number;
  kind: LifeEventKind;
  /** Player whose life changed, who was eliminated, or who OWNED the destroyed Royal. */
  targetPlayerId: string;
  /** Life lost or gained, always positive; 0 for eliminations and royal_destroyed. */
  amount: number;
  /** The target's life total after this event (never below 0). */
  resultingLife: number;
  /** Player who caused the event, when attributable. */
  actorPlayerId?: string;
  /** The card responsible: the Club/Joker/Heart played, or the attacking Royal. */
  sourceCardId?: CardId;
  /** For kind "royal_destroyed": the Royal that was removed. */
  destroyedRoyalId?: CardId;
}

export type Zone = "deck" | "mine" | "abyss" | "hand" | "court";

export type TurnPhase =
  | "draw"
  | "main"
  | "declare_attacks"
  | "declare_blocks"
  | "assign_damage_order"
  | "duel_attacker_turn"
  | "duel_blocker_turn"
  | "resolve_combat"
  | "end_turn"
  | "discard"
  | "respond_to_club"
  | "interrupt_window";

/**
 * A single card play that has been placed on the LIFO interrupt stack,
 * waiting to resolve. `action` is a raw GameAction (imported as `unknown`
 * here to avoid a circular import between types.ts and actions.ts; the
 * interrupt engine in dispatcher.ts narrows it back to GameAction).
 */
export interface InterruptEntry {
  playerId: string;
  action: unknown;
}

export interface InterruptStackState {
  /** LIFO stack of pending interrupts; the last element is the top (resolves first). */
  entries: InterruptEntry[];
  /** The phase to restore once the stack is fully drained. */
  returnPhase: TurnPhase;
  /** Player who currently has priority to add another interrupt or pass. */
  priorityPlayerId: string;
  /** Players who have passed priority in a row since the last push/resolve. */
  passedPlayerIds: string[];
}

export interface AttackTargetGroup {
  targetPlayerId: string;
  royalCardIds: CardId[];
}

export interface GameState {
  matchId: string;
  phase: TurnPhase;
  turnNumber: number;
  activePlayerId: string;
  turnOrder: string[];
  players: Record<string, PlayerState>;
  deck: CardId[];
  mine: CardId[];
  abyss: CardId[];
  attacks: AttackDeclaration[];
  hasAttackedThisTurn: boolean;
  duelContext?: DuelContext;
  lastCombatSummary?: CombatSummary;
  /** Last direct (non-combat) damage event, for client hit-effect attribution. */
  lastDirectHit?: DirectHit;
  /** Elimination announcements, for client banners explaining court sweeps. */
  lastEliminations?: EliminationEvent[];
  /** Rolling feed of life-total changes (capped), for detailed client logs. */
  lifeEvents?: LifeEvent[];
  pendingClubDebuff?: PendingClubDebuff;
  /** Targeted opponents who still need to submit (or pass on) blocks during "declare_blocks". Cleared once all have submitted. */
  pendingBlockDefenders?: string[];
  /**
   * Defenders who have already taken their one Diamond action (draw or boost)
   * during the current "declare_blocks" window. A defender is a NON-active
   * player reacting on the attacker's turn, so their own
   * `hasPlayedDiamondThisTurn` flag still reflects their previous turn and
   * cannot gate this — hence per-combat tracking, reset by declareAttack.
   */
  blockDiamondUsedBy?: string[];
  /** Ordered queue of remaining opponent IDs (with blocked pairs) still waiting to have their fight resolved, after the one currently in duelContext. */
  duelQueue?: string[];
  /** Accumulates resolved combat pairs across every opponent fought this combat, so the final lastCombatSummary covers all of them. */
  combatPairsAccumulator?: CombatPairOutcome[];
  /** Accumulates auto-passed player IDs across every opponent fought this combat. */
  combatAutoPassedAccum?: string[];
  /** True once any duel phase in this combat has been shown to clients (across the whole duel queue). */
  combatDuelShownAccum?: boolean;
  interruptStack?: InterruptStackState;
  /**
   * Turn clock for public (Quick Play / open table) matches; absent in friend
   * and vs-AI matches, which have no clock. See game/turnClock.ts.
   */
  turnClock?: TurnClock;
}

/**
 * Whoever holds priority (getTurnHolderId) must act before deadlineAt. The
 * deadline restarts whenever the holder or the turn changes. When it passes,
 * the server acts for the holder (ends the turn, passes the block or duel) and
 * counts a miss; MAX_MISSED_TURNS misses in a row forfeit the player. Any
 * action of the player's own resets their count.
 */
export interface TurnClock {
  holderId: string;
  turnNumber: number;
  /** Epoch ms when the holder's time started. */
  startedAt: number;
  /** Epoch ms when the holder's time runs out. */
  deadlineAt: number;
  durationMs: number;
  /** Consecutive timeouts per player. */
  misses: Record<string, number>;
}

export type Result<T, E extends string = string> =
  | { ok: true; value: T }
  | { ok: false; error: E };

export function ok<T>(value: T): Result<T> {
  return { ok: true, value };
}

export function err<T>(error: string): Result<T> {
  return { ok: false, error };
}
