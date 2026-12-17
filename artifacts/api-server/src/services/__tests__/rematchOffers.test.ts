import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { RematchOffers } from "../rematchOffers";

const A = "a";
const B = "b";
const C = "c";

function setup(windowMs = 15_000) {
  const sent: Record<string, unknown>[] = [];
  const created: string[][] = [];
  let n = 0;
  const offers = new RematchOffers({
    async createAndStart(_old, ids) {
      created.push(ids);
      return `new-${++n}`;
    },
    broadcast: (_old, payload) => sent.push(payload),
    windowMs: () => windowMs,
  });
  return { offers, sent, created };
}

describe("RematchOffers", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("starts the rematch once every player accepts", async () => {
    const { offers, sent, created } = setup();
    const first = await offers.accept("m1", A, [A, B]);
    expect(first.ok && first.offer.status).toBe("pending");
    expect(sent.at(-1)).toMatchObject({ type: "rematch_offer", fromUserId: A });
    const second = await offers.accept("m1", B, [A, B]);
    expect(second.ok && second.offer).toMatchObject({ status: "accepted", newMatchId: "new-1" });
    expect(created).toEqual([[A, B]]);
    expect(sent.at(-1)).toMatchObject({ type: "rematch", matchId: "new-1", started: true });
    // A late repeat press gets the same new match.
    const again = await offers.accept("m1", A, [A, B]);
    expect(again.ok && again.offer.newMatchId).toBe("new-1");
    expect(created).toHaveLength(1);
  });

  it("pressing twice does not count as both players", async () => {
    const { offers, created } = setup();
    await offers.accept("m1", A, [A, B]);
    const r = await offers.accept("m1", A, [A, B]);
    expect(r.ok && r.offer.status).toBe("pending");
    expect(created).toHaveLength(0);
  });

  it("expires after the window and refuses later presses", async () => {
    const { offers, sent, created } = setup(15_000);
    await offers.accept("m1", A, [A, B]);
    await vi.advanceTimersByTimeAsync(14_000);
    expect(offers.view("m1")!.remainingMs).toBe(1_000);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(sent.at(-1)).toMatchObject({ type: "rematch_expired" });
    const late = await offers.accept("m1", B, [A, B]);
    expect(late.ok).toBe(false);
    expect(created).toHaveLength(0);
  });

  it("a decline ends it for everyone", async () => {
    const { offers, sent } = setup();
    await offers.accept("m1", A, [A, B]);
    const v = await offers.decline("m1", B, [A, B]);
    expect(v).toMatchObject({ status: "declined", declinedUserId: B });
    expect(sent.at(-1)).toMatchObject({ type: "rematch_declined", userId: B });
    expect((await offers.accept("m1", A, [A, B])).ok).toBe(false);
  });

  it("declining before anyone asked blocks a later offer", async () => {
    const { offers } = setup();
    await offers.decline("m1", B, [A, B]);
    const r = await offers.accept("m1", A, [A, B]);
    expect(r.ok).toBe(false);
  });

  it("needs all three in a 3-player rematch, and refuses outsiders", async () => {
    const { offers, created } = setup();
    await offers.accept("m1", A, [A, B, C]);
    await offers.accept("m1", B, [A, B, C]);
    expect(offers.view("m1")!.status).toBe("pending");
    expect((await offers.accept("m1", "x", [A, B, C])).ok).toBe(false);
    await offers.accept("m1", C, [A, B, C]);
    expect(created).toEqual([[A, B, C]]);
  });

  it("refuses a rematch with fewer than two players", async () => {
    const { offers } = setup();
    expect((await offers.accept("m1", A, [A])).ok).toBe(false);
  });
});
