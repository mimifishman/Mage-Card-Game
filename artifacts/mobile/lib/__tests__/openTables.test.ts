import { describe, it, expect } from "vitest";
import { formatWaiting, seatsLabel, tableAction } from "../openTables";

describe("open tables helpers", () => {
  it("formats waiting time", () => {
    expect(formatWaiting(10_000)).toBe("just now");
    expect(formatWaiting(61_000)).toBe("1 min");
    expect(formatWaiting(12 * 60_000 + 5)).toBe("12 min");
  });
  it("labels seats", () => {
    expect(seatsLabel(2, 4)).toBe("2 of 4 seats taken");
  });
  it("picks the action for a table", () => {
    const t = { matchId: "m", hostUserId: "h", players: [{ userId: "h" }], playerCount: 1, seats: 2 };
    expect(tableAction(t, "h")).toBe("open");
    expect(tableAction(t, "x")).toBe("join");
    expect(tableAction({ ...t, playerCount: 2, players: [{ userId: "h" }, { userId: "y" }] }, "x")).toBe("full");
  });
});
