// @ts-check
import { describe, expect, it } from "vitest";
import { packetTargets, reviseTarget } from "../ui/src/targets.mjs";

/** @param {Partial<import("../ui/src/targets.mjs").Packet> & { file: string }} p */
const packet = (p) => ({
  path: `.factory/packets/${p.file}`,
  title: "",
  issue: null,
  part: 1,
  of: 1,
  missing: [],
  warnings: [],
  ...p,
});

/** As GET /api/packets returns them. */
const packets = [
  packet({ file: "5.md", title: "Posted single", issue: 5 }),
  packet({ file: "9.md", title: "Split one", issue: 9, part: 1, of: 2 }),
  packet({ file: "9-2.md", title: "Split two", issue: 10, part: 2, of: 2 }),
  packet({ file: "12.md", title: "Unposted numbered" }),
  packet({ file: "some-idea.md", title: "Unposted slug" }),
];

const targets = (command) => packetTargets(command, packets).map((t) => t.target);

describe("packetTargets", () => {
  it("lists every packet by its path for check and post", () => {
    const paths = packets.map((p) => p.path);
    expect(targets("check")).toEqual(paths);
    expect(targets("post")).toEqual(paths);
  });

  it("lists every draft once for revise, by issue number or key", () => {
    expect(targets("revise")).toEqual(["5", "9", "12", "some-idea"]);
  });

  it("lists only the posted packets for build, once per issue", () => {
    expect(targets("build")).toEqual(["5", "9", "10"]);
  });

  it("lists nothing for draft or an unknown command", () => {
    expect(packetTargets("draft", packets)).toEqual([]);
    expect(packetTargets("nope", packets)).toEqual([]);
  });

  it("labels each with the file, title, issue and part", () => {
    const [single, split] = packetTargets("check", packets);
    expect(single.label).toBe("5.md · Posted single · #5");
    expect(split.label).toBe("9.md · Split one · #9 · 1 of 2");
    expect(packetTargets("revise", packets)[3].label).toBe(
      "some-idea.md · Unposted slug · not posted",
    );
  });
});

describe("reviseTarget", () => {
  it("names a draft by its first part's issue number or key", () => {
    expect(reviseTarget("123.md")).toBe("123");
    expect(reviseTarget("123-2.md", 2)).toBe("123");
    expect(reviseTarget("some-idea-2.md", 2)).toBe("some-idea");
  });
});
