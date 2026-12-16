import { beforeEach, describe, expect, it } from "vitest";
import { getOrCreateRematch, resetRematchesForTest } from "../rematch";

function fakeDeps(openIds: Set<string>) {
  let n = 0;
  const created: string[] = [];
  return {
    created,
    deps: {
      create: async () => {
        // Yield so concurrent callers really overlap.
        await new Promise((r) => setTimeout(r, 5));
        const id = `new-${++n}`;
        created.push(id);
        openIds.add(id);
        return id;
      },
      isOpen: async (id: string) => openIds.has(id),
    },
  };
}

describe("getOrCreateRematch", () => {
  beforeEach(() => resetRematchesForTest());

  it("gives both players the same room when they press at the same time", async () => {
    const open = new Set<string>();
    const { deps, created } = fakeDeps(open);
    const [a, b] = await Promise.all([
      getOrCreateRematch("old-1", deps),
      getOrCreateRematch("old-1", deps),
    ]);
    expect(created).toHaveLength(1);
    expect(a.matchId).toBe(b.matchId);
    expect([a.created, b.created].sort()).toEqual([false, true]);
  });

  it("gives a later press the room that is still open", async () => {
    const open = new Set<string>();
    const { deps, created } = fakeDeps(open);
    const first = await getOrCreateRematch("old-1", deps);
    const second = await getOrCreateRematch("old-1", deps);
    expect(second).toEqual({ matchId: first.matchId, created: false });
    expect(created).toHaveLength(1);
  });

  it("makes a new room when the old rematch room is finished", async () => {
    const open = new Set<string>();
    const { deps, created } = fakeDeps(open);
    const first = await getOrCreateRematch("old-1", deps);
    open.delete(first.matchId);
    const second = await getOrCreateRematch("old-1", deps);
    expect(second.created).toBe(true);
    expect(second.matchId).not.toBe(first.matchId);
    expect(created).toHaveLength(2);
  });

  it("keeps rooms for different finished matches apart", async () => {
    const open = new Set<string>();
    const { deps } = fakeDeps(open);
    const a = await getOrCreateRematch("old-1", deps);
    const b = await getOrCreateRematch("old-2", deps);
    expect(a.matchId).not.toBe(b.matchId);
  });

  it("lets the next press try again when making the room fails", async () => {
    const open = new Set<string>();
    const { deps } = fakeDeps(open);
    await expect(
      getOrCreateRematch("old-1", { ...deps, create: async () => { throw new Error("db down"); } }),
    ).rejects.toThrow("db down");
    const ok = await getOrCreateRematch("old-1", deps);
    expect(ok.created).toBe(true);
  });
});
