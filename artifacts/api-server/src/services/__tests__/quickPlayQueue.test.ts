import { describe, it, expect, vi } from "vitest";
import {
  QuickPlayQueue,
  STALE_ENTRY_MS,
  MATCHED_MEMORY_MS,
  REPEAT_JOIN_MS,
  type QuickPlayDeps,
} from "../quickPlayQueue";
import { planMatchResults } from "../matchResults";

function setup(overrides: Partial<QuickPlayDeps> = {}) {
  let clock = 1_000_000;
  let nextMatch = 1;
  const watching = new Set<string>();
  const notify = vi.fn();
  const createMatch = vi.fn(async (_a: string, _b: string) => `match-${nextMatch++}`);
  const queue = new QuickPlayQueue({
    createMatch,
    notify,
    isWatching: (u) => watching.has(u),
    now: () => clock,
    ...overrides,
  });
  return {
    queue,
    notify,
    createMatch,
    watching,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe("QuickPlayQueue", () => {
  it("queues the first player and pairs the second with them", async () => {
    const { queue, createMatch, notify } = setup();

    expect(await queue.join("alice")).toMatchObject({ status: "searching" });
    expect(await queue.join("bob")).toEqual({ status: "matched", matchId: "match-1" });

    // The player who waited longer is passed first.
    expect(createMatch).toHaveBeenCalledWith("alice", "bob");
    expect(notify).toHaveBeenCalledWith("alice", { type: "quick_match_found", matchId: "match-1" });
    expect(notify).toHaveBeenCalledWith("bob", { type: "quick_match_found", matchId: "match-1" });
    expect(await queue.status("alice")).toMatchObject({ status: "matched", matchId: "match-1" });
    expect(queue.size()).toBe(0);
  });

  it("matches first come, first served", async () => {
    const { queue, createMatch, watching } = setup();
    watching.add("alice");
    watching.add("bob");
    await queue.join("alice");
    // Bob joins while alice waits → they pair; carol then waits alone.
    await queue.join("bob");
    expect(await queue.join("carol")).toMatchObject({ status: "searching" });
    await queue.join("dave");
    expect(createMatch.mock.calls).toEqual([
      ["alice", "bob"],
      ["carol", "dave"],
    ]);
  });

  it("never pairs a player with themselves", async () => {
    const { queue, createMatch } = setup();
    await queue.join("alice");
    expect(await queue.join("alice")).toMatchObject({ status: "searching" });
    expect(createMatch).not.toHaveBeenCalled();
    expect(queue.size()).toBe(1);
  });

  it("keeps the original queue time when a searching player joins again", async () => {
    const { queue, advance } = setup();
    const first = await queue.join("alice");
    advance(5_000);
    expect(await queue.join("alice")).toEqual(first);
  });

  it("pairs only one joiner with a waiting player when two join at once", async () => {
    const { queue, createMatch } = setup();
    await queue.join("alice");
    const [bob, carol] = await Promise.all([queue.join("bob"), queue.join("carol")]);
    expect(bob).toEqual({ status: "matched", matchId: "match-1" });
    expect(carol).toMatchObject({ status: "searching" });
    expect(createMatch).toHaveBeenCalledTimes(1);
  });

  it("drops a player whose searching socket closed", async () => {
    const { queue, createMatch, watching } = setup();
    watching.add("alice");
    await queue.join("alice");
    watching.delete("alice");
    await queue.socketClosed("alice");
    expect(await queue.join("bob")).toMatchObject({ status: "searching" });
    expect(createMatch).not.toHaveBeenCalled();
  });

  it("drops a player with no socket who stopped polling", async () => {
    const { queue, createMatch, advance } = setup();
    await queue.join("alice");
    advance(STALE_ENTRY_MS + 1);
    expect(await queue.join("bob")).toMatchObject({ status: "searching" });
    expect(createMatch).not.toHaveBeenCalled();
  });

  it("keeps a player present while they poll status", async () => {
    const { queue, createMatch, advance } = setup();
    await queue.join("alice");
    advance(STALE_ENTRY_MS - 1_000);
    await queue.status("alice");
    advance(STALE_ENTRY_MS - 1_000);
    expect(await queue.join("bob")).toMatchObject({ status: "matched" });
    expect(createMatch).toHaveBeenCalledWith("alice", "bob");
  });

  it("keeps a player with an open socket however long they wait", async () => {
    const { queue, watching, advance } = setup();
    watching.add("alice");
    await queue.join("alice");
    advance(10 * 60_000);
    expect(await queue.join("bob")).toMatchObject({ status: "matched" });
  });

  it("leave removes a searching player", async () => {
    const { queue, createMatch } = setup();
    await queue.join("alice");
    expect(await queue.leave("alice")).toEqual({ status: "idle" });
    expect(await queue.status("alice")).toMatchObject({ status: "idle" });
    await queue.join("bob");
    expect(createMatch).not.toHaveBeenCalled();
  });

  it("leave after a match was found returns the match", async () => {
    const { queue } = setup();
    await queue.join("alice");
    await queue.join("bob");
    expect(await queue.leave("alice")).toEqual({ status: "matched", matchId: "match-1" });
    // Only once: a second leave is a plain leave.
    expect(await queue.leave("alice")).toEqual({ status: "idle" });
  });

  it("treats a quick repeat join as the same request, a later one as a new search", async () => {
    const { queue, advance, createMatch } = setup();
    await queue.join("alice");
    await queue.join("bob");
    advance(REPEAT_JOIN_MS - 1);
    expect(await queue.join("bob")).toEqual({ status: "matched", matchId: "match-1" });
    advance(2);
    expect(await queue.join("bob")).toMatchObject({ status: "searching" });
    expect(createMatch).toHaveBeenCalledTimes(1);
  });

  it("forgets a found match after a while", async () => {
    const { queue, advance } = setup();
    await queue.join("alice");
    await queue.join("bob");
    advance(MATCHED_MEMORY_MS);
    expect(await queue.status("alice")).toMatchObject({ status: "idle" });
  });

  it("never offers a finished match again", async () => {
    const { queue, advance } = setup();
    await queue.join("alice");
    await queue.join("bob");
    await queue.forgetMatch("match-1");
    // Status (e.g. sent when the searching socket opens) no longer reports it…
    expect(await queue.status("alice")).toMatchObject({ status: "idle" });
    expect(await queue.leave("bob")).toEqual({ status: "idle" });
    // …and an immediate new search really searches.
    advance(1_000);
    expect(await queue.join("alice")).toMatchObject({ status: "searching" });
  });

  it("counts other present searchers, never the caller or stale ones", async () => {
    const { queue, watching, advance } = setup();
    expect(await queue.status("viewer")).toEqual({ status: "idle", playersSearching: 0 });
    watching.add("alice");
    await queue.join("alice");
    expect(await queue.status("viewer")).toEqual({ status: "idle", playersSearching: 1 });
    // Alice doesn't count herself.
    expect(await queue.status("alice")).toMatchObject({ status: "searching", playersSearching: 0 });
    // Alice's socket closed and she stopped polling: no longer counted.
    watching.delete("alice");
    advance(STALE_ENTRY_MS + 1);
    expect(await queue.status("viewer")).toEqual({ status: "idle", playersSearching: 0 });
  });

  it("puts the waiting player back when the match can't be created", async () => {
    const createMatch = vi
      .fn<(a: string, b: string) => Promise<string>>()
      .mockRejectedValueOnce(new Error("db down"))
      .mockResolvedValueOnce("match-ok");
    const { queue, notify } = setup({ createMatch });
    await queue.join("alice");
    await expect(queue.join("bob")).rejects.toThrow("db down");
    expect(notify).not.toHaveBeenCalled();
    expect(await queue.status("alice")).toMatchObject({ status: "searching" });
    // The queue still works after the failure.
    expect(await queue.join("carol")).toEqual({ status: "matched", matchId: "match-ok" });
  });
});

describe("planMatchResults", () => {
  it("records a win and losses", () => {
    expect(planMatchResults(["a", "b", "c"], "a")).toEqual({ a: "win", b: "loss", c: "loss" });
  });

  it("records a forfeit for the player who left a match an opponent won", () => {
    expect(planMatchResults(["a", "b"], "b", "a")).toEqual({ a: "forfeit", b: "win" });
  });

  it("records no result for others when a match ends with no winner", () => {
    expect(planMatchResults(["a", "b", "c"], null, "a")).toEqual({
      a: "forfeit",
      b: "no_result",
      c: "no_result",
    });
    expect(planMatchResults(["a", "b"], null)).toEqual({ a: "no_result", b: "no_result" });
  });
});
