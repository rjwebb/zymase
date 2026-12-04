// @ts-check
import { describe, expect, it } from "vitest";
import { blockedWarnings, draftSummary, partNote, postSpec, reviewing } from "../ui/src/review.mjs";
import { bundles } from "../ui/src/work.mjs";

const ID = "11111111-2222-4333-8444-555555555555";

/** @param {Partial<import("../ui/src/work.mjs").DraftPacket> & { file: string }} p */
const packet = (p) => ({
  path: `.factory/packets/${p.file}`,
  title: p.file,
  issue: null,
  part: 1,
  of: 3,
  missing: [],
  warnings: [],
  bundle: ID,
  ...p,
});

/** @param {{ issue2?: number | null, archived?: string | null, draft?: { cost: number, ms: number } | null }} [o] */
const split = ({ issue2 = null, archived = null, draft = null } = {}) => {
  const list = bundles({
    ideas: { local: [], github: [] },
    packets: [
      packet({ file: "x.md", part: 1, scope: ["lib/a.mjs"] }),
      packet({
        file: "x-2.md",
        part: 2,
        issue: issue2,
        blockedByParts: [1],
        scope: ["lib/packet-command.mjs", "bin/zymase.mjs", "lib/b.mjs", "lib/c.mjs"],
      }),
      packet({ file: "x-3.md", part: 3, scope: [] }),
    ],
    runs: [],
    records: [
      {
        id: ID,
        idea: null,
        packets: [],
        issues: [],
        runs: [],
        branches: [],
        prs: [],
        archived,
        draft,
      },
    ],
  });
  expect(list).toHaveLength(1);
  return list[0];
};

describe("reviewing", () => {
  it("is true for a split whose parts are all drafts", () => {
    expect(reviewing(split())).toBe(true);
  });

  it("is false once any part is posted", () => {
    expect(reviewing(split({ issue2: 12 }))).toBe(false);
  });

  it("is false for an archived bundle", () => {
    expect(reviewing(split({ archived: "2026-01-01T00:00:00Z" }))).toBe(false);
  });

  it("is false for a bundle of one part", () => {
    const [one] = bundles({
      ideas: { local: [], github: [] },
      packets: [packet({ file: "y.md", of: 1, bundle: null })],
      runs: [],
    });
    expect(reviewing(one)).toBe(false);
  });
});

describe("postSpec", () => {
  it("posts the ticked parts from part 1's draft", () => {
    expect(postSpec(split(), new Set([2, 3]))).toEqual({
      command: "post",
      target: ".factory/packets/x.md",
      opts: { yes: true, parts: "2,3" },
    });
  });

  it("leaves parts out when every part is ticked", () => {
    expect(postSpec(split(), new Set([1, 2, 3])).opts).toEqual({ yes: true });
  });
});

describe("blockedWarnings", () => {
  it("names an unticked blocker", () => {
    expect(blockedWarnings(split().parts, new Set([2, 3]))).toEqual([
      "Part 2 is blocked by part 1, which stays a draft",
    ]);
  });

  it("says nothing when the blocker is ticked too, or the blocked part is not", () => {
    expect(blockedWarnings(split().parts, new Set([1, 2, 3]))).toEqual([]);
    expect(blockedWarnings(split().parts, new Set([1, 3]))).toEqual([]);
  });
});

describe("partNote", () => {
  it("counts the Scope's paths and names the first two", () => {
    const parts = split().parts;
    expect(partNote(parts[1])).toBe("4 paths · lib/packet-command.mjs, bin/zymase.mjs +2");
    expect(partNote(parts[0])).toBe("1 path · lib/a.mjs");
    expect(partNote(parts[2])).toBe("no paths in its Scope");
  });
});

describe("draftSummary", () => {
  it("gives the draft's time and cost", () => {
    expect(draftSummary(split({ draft: { cost: 1.2, ms: 4 * 60_000 } }))).toBe("took 4m · $1.20");
  });

  it("is null when the record has no draft", () => {
    expect(draftSummary(split())).toBeNull();
  });
});
