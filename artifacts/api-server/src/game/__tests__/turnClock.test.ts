import { describe, it, expect } from "vitest";
import {
  startTurnClock,
  syncTurnClock,
  recordMiss,
  isClockExpired,
  MAX_MISSED_TURNS,
} from "../turnClock";
import { forfeitPlayer, advanceTurn, isGameOver } from "../turn";
import { dispatchAction } from "../dispatcher";
import { fallbackAction } from "../bot";
import { buildPlayerView } from "../serializer";
import { makeState, makePlayer, P1, P2 } from "./helpers";
import type { GameState, RoyalInCourt } from "../types";

const P3 = "player-3";
const P4 = "player-4";
const T0 = 1_000_000;
const D = 90_000;

function royal(cardId: string): RoyalInCourt {
  return {
    cardId,
    hasAttackedThisTurn: false,
    hasteLocked: false,
    damageTaken: 0,
    buffAttack: 0,
    buffHealth: 0,
    attachedCards: [],
  };
}

function fourPlayers(overrides: Partial<GameState> = {}): GameState {
  return makeState({
    turnOrder: [P1, P2, P3, P4],
    players: {
      [P1]: makePlayer(P1, { hasHadFirstTurn: true }),
      [P2]: makePlayer(P2, { hasHadFirstTurn: true }),
      [P3]: makePlayer(P3, { hasHadFirstTurn: true }),
      [P4]: makePlayer(P4, { hasHadFirstTurn: true }),
    },
    deck: ["2H", "3H", "4H", "5H", "6H", "7H"],
    ...overrides,
  });
}

describe("turn clock", () => {
  it("starts on the player holding priority with the full duration", () => {
    const s = startTurnClock(makeState(), T0, D);
    expect(s.turnClock).toMatchObject({ holderId: P1, turnNumber: 1, startedAt: T0, deadlineAt: T0 + D });
    expect(isClockExpired(s, T0 + D - 1)).toBe(false);
    expect(isClockExpired(s, T0 + D)).toBe(true);
  });

  it("does not restart while the same player keeps acting in the same turn", () => {
    const s = startTurnClock(makeState(), T0, D);
    const later = syncTurnClock(s, T0 + 30_000, { actorId: P1 });
    expect(later.turnClock!.deadlineAt).toBe(T0 + D);
  });

  it("restarts when priority moves to another player", () => {
    const s = startTurnClock(makeState(), T0, D);
    const blocks = syncTurnClock(
      {
        ...s,
        phase: "declare_blocks",
        attacks: [{ attackerPlayerId: P1, attackerCardId: "KH", targetPlayerId: P2 }],
      },
      T0 + 10_000,
      { actorId: P1 },
    );
    expect(blocks.turnClock).toMatchObject({ holderId: P2, deadlineAt: T0 + 10_000 + D });
  });

  it("restarts on a new turn even for the same holder", () => {
    const s = startTurnClock(makeState(), T0, D);
    const next = syncTurnClock({ ...s, turnNumber: 2, activePlayerId: P2 }, T0 + 5_000);
    expect(next.turnClock).toMatchObject({ holderId: P2, turnNumber: 2, deadlineAt: T0 + 5_000 + D });
  });

  it("counts misses and resets them when the player acts on their own", () => {
    let s = startTurnClock(makeState(), T0, D);
    s = recordMiss(s, P1).state;
    expect(s.turnClock!.misses[P1]).toBe(1);
    // A forced (timed-out) move keeps the count.
    expect(syncTurnClock(s, T0, { actorId: P1, timedOut: true }).turnClock!.misses[P1]).toBe(1);
    // A real move clears it.
    expect(syncTurnClock(s, T0, { actorId: P1 }).turnClock!.misses[P1]).toBe(0);
    const twice = recordMiss(s, P1);
    expect(twice.misses).toBe(MAX_MISSED_TURNS);
  });

  it("stops at game over", () => {
    let s = startTurnClock(makeState(), T0, D);
    s = { ...s, players: { ...s.players, [P2]: makePlayer(P2, { isEliminated: true, life: 0 }) } };
    expect(syncTurnClock(s, T0).turnClock!.deadlineAt).toBe(0);
  });

  it("leaves untimed matches alone", () => {
    const s = makeState();
    expect(syncTurnClock(s, T0, { actorId: P1 })).toBe(s);
    expect(buildPlayerView(s, P1).turnClock).toBeUndefined();
  });

  it("shows time left in every player's view", () => {
    const s = startTurnClock(makeState(), Date.now(), D);
    const view = buildPlayerView(s, P2);
    expect(view.turnClock!.holderId).toBe(P1);
    expect(view.turnClock!.remainingMs).toBeGreaterThan(D - 1_000);
    expect(view.turnClock!.remainingMs).toBeLessThanOrEqual(D);
  });
});

describe("forced moves on timeout", () => {
  it("ending the turn in main passes play to the next player", () => {
    const s = makeState({ players: { [P1]: makePlayer(P1), [P2]: makePlayer(P2, { hasHadFirstTurn: true }) }, deck: ["2H"] });
    const res = dispatchAction(s, P1, fallbackAction(s, P1));
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value.activePlayerId).toBe(P2);
  });

  it("a timed-out defender passes their blocks", () => {
    const s = makeState({
      phase: "declare_blocks",
      players: {
        [P1]: makePlayer(P1, { court: [royal("KH")] }),
        [P2]: makePlayer(P2, { court: [royal("QS")] }),
      },
      attacks: [{ attackerPlayerId: P1, attackerCardId: "KH", targetPlayerId: P2 }],
      pendingBlockDefenders: [P2],
    });
    const action = fallbackAction(s, P2);
    expect(action.type).toBe("confirm_declare_blocks");
    const res = dispatchAction(s, P2, action);
    expect(res.ok).toBe(true);
  });
});

describe("forfeitPlayer (3-4 players play on)", () => {
  it("drops a waiting player out and keeps the turn where it is", () => {
    const s = fourPlayers({ players: { ...fourPlayers().players, [P3]: makePlayer(P3, { court: [royal("KC")] }) } });
    const out = forfeitPlayer(s, P3);
    expect(out.players[P3]!.isEliminated).toBe(true);
    expect(out.abyss).toContain("KC");
    expect(out.activePlayerId).toBe(P1);
    expect(out.phase).toBe("main");
    expect(isGameOver(out)).toBe(false);
  });

  it("passes the turn to the next seat when the active player forfeits", () => {
    const s = fourPlayers({ activePlayerId: P2 });
    const out = forfeitPlayer(s, P2);
    expect(out.players[P2]!.isEliminated).toBe(true);
    expect(out.activePlayerId).toBe(P3);
    expect(out.phase).toBe("main");
  });

  it("clears an attack aimed at the forfeiter", () => {
    const s = fourPlayers({
      phase: "declare_blocks",
      players: {
        ...fourPlayers().players,
        [P1]: makePlayer(P1, { court: [royal("KH")], hasHadFirstTurn: true }),
      },
      attacks: [{ attackerPlayerId: P1, attackerCardId: "KH", targetPlayerId: P4 }],
      pendingBlockDefenders: [P4],
    });
    const out = forfeitPlayer(s, P4);
    expect(out.attacks).toHaveLength(0);
    expect(out.activePlayerId).toBe(P1);
    expect(out.phase).toBe("main");
  });

  it("is a no-op for a player already out", () => {
    const s = fourPlayers();
    const once = forfeitPlayer(s, P4);
    expect(forfeitPlayer(once, P4)).toBe(once);
  });
});

describe("advanceTurn", () => {
  it("skips to the next seat after an eliminated active player, not the first seat", () => {
    const s = fourPlayers({
      activePlayerId: P3,
      players: { ...fourPlayers().players, [P3]: makePlayer(P3, { isEliminated: true, life: 0 }) },
    });
    const res = advanceTurn(s);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value.activePlayerId).toBe(P4);
  });
});
