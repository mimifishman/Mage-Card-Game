import { describe, it, expect } from "vitest";
import { renameShortIds, shortId } from "@/lib/matchLog";

const ALICE = "686c84eb-1234-4abc-9def-000000000001";
const BOB = "a1b2c3d4-5678-4abc-9def-000000000002";

describe("renameShortIds", () => {
  it("replaces a short-id actor written before names loaded", () => {
    const entries = [{ id: 1, text: "— turn 1", actor: shortId(ALICE) }];
    const out = renameShortIds(entries, { [ALICE]: "Alice", [BOB]: "Bob" });
    expect(out[0]).toEqual({ id: 1, text: "— turn 1", actor: "Alice" });
  });

  it("replaces short ids inside text and sublines", () => {
    const entries = [
      {
        text: `burned 5♦ to boost ${shortId(BOB)}'s Vault`,
        actor: "You",
        sublines: [`destroyed by ${shortId(ALICE)}`, "no change"],
      },
    ];
    const out = renameShortIds(entries, { [ALICE]: "Alice", [BOB]: "Bob" });
    expect(out[0].text).toBe("burned 5♦ to boost Bob's Vault");
    expect(out[0].actor).toBe("You");
    expect(out[0].sublines).toEqual(["destroyed by Alice", "no change"]);
  });

  it("returns the same array when nothing needs renaming", () => {
    const entries = [{ text: "— turn 2", actor: "Alice" }, { text: "drew a card" }];
    const out = renameShortIds(entries, { [ALICE]: "Alice" });
    expect(out).toBe(entries);
  });

  it("keeps untouched entries as the same objects", () => {
    const keep = { text: "drew a card", actor: "You" };
    const entries = [keep, { text: "— turn 1", actor: shortId(ALICE) }];
    const out = renameShortIds(entries, { [ALICE]: "Alice" });
    expect(out).not.toBe(entries);
    expect(out[0]).toBe(keep);
    expect(out[1].actor).toBe("Alice");
  });

  it("ignores empty names", () => {
    const entries = [{ text: "— turn 1", actor: shortId(ALICE) }];
    expect(renameShortIds(entries, { [ALICE]: "" })).toBe(entries);
  });
});
