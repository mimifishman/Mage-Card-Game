import { describe, it, expect } from "vitest";
import { formatClock, localDeadline, forfeitLine } from "../turnClock";

describe("formatClock", () => {
  it("formats minutes and seconds, rounding up", () => {
    expect(formatClock(90_000)).toBe("1:30");
    expect(formatClock(6_001)).toBe("0:07");
    expect(formatClock(0)).toBe("0:00");
    expect(formatClock(-500)).toBe("0:00");
  });
});

describe("localDeadline", () => {
  it("counts from when the view arrived", () => {
    expect(localDeadline(30_000, 1_000)).toBe(31_000);
    expect(localDeadline(-5, 1_000)).toBe(1_000);
  });
});

describe("forfeitLine", () => {
  it("explains timeouts and disconnects from both sides", () => {
    expect(forfeitLine("timeout", "Ana", false)).toBe("Ana ran out of time twice in a row and forfeited.");
    expect(forfeitLine("timeout", "Ana", true)).toMatch(/^You ran out of time/);
    expect(forfeitLine("disconnect", "Ana", false)).toBe("Ana disconnected and didn't come back in time.");
    expect(forfeitLine("win", "Ana", false)).toBeNull();
    expect(forfeitLine(null, null, false)).toBeNull();
  });
});
