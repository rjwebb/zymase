// @ts-check
import { describe, expect, it } from "vitest";
import {
  bundles,
  bundlesAt,
  DEFAULT_STAGES,
  findBundle,
  listedBundles,
  prsUrl,
  stageCounts,
} from "../ui/src/work.mjs";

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

/** @param {string} file @param {string} title @param {string} [stage] */
const local = (file, title, stage = "idea") => ({
  file,
  path: `.factory/ideas/${file}`,
  title,
  text: `${title}\n\nMore.\n`,
  stage,
});

const URL = "https://github.com/o/r/issues";

/** @param {number} number @param {string} state @param {number} finishedAt @param {string} [branch] */
const run = (number, state, finishedAt, branch = `factory/${number}-x`) => ({
  dir: `${number}-${finishedAt}`,
  finishedAt,
  issue: { number, title: `Issue ${number}`, url: `${URL}/${number}` },
  state,
  reasons: state === "PR_READY" ? [] : ["it failed"],
  cost: 1.5,
  branch,
  commits: [],
});

const noIdeas = { local: [], issues: [] };
/** @param {string} key @param {any[]} items */
const find = (key, items) => items.find((item) => item.key === key);

describe("bundles", () => {
  it("lists a local idea with no draft at stage idea, keyed by its file name", () => {
    const items = bundles({
      ideas: { local: [local("add-a-flag.md", "Add a flag")], issues: [] },
      packets: [],
      runs: [],
    });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      key: "add-a-flag",
      stage: "idea",
      idea: {
        path: ".factory/ideas/add-a-flag.md",
        title: "Add a flag",
        text: "Add a flag\n\nMore.\n",
      },
      parts: [],
    });
  });

  it("lists an open GitHub issue with no draft at stage idea, keyed by its number", () => {
    const items = bundles({
      ideas: { local: [], issues: [{ number: 7, title: "Fix it", url: `${URL}/7` }] },
      packets: [],
      runs: [],
    });
    expect(items).toEqual([
      expect.objectContaining({
        key: "7",
        stage: "idea",
        idea: expect.objectContaining({ number: 7, title: "Fix it", url: `${URL}/7` }),
        parts: [],
      }),
    ]);
  });

  it("joins an idea to its draft <key>.md, at stage draft while it has no issue", () => {
    const items = bundles({
      ideas: { local: [local("add-a-flag.md", "Add a flag", "draft")], issues: [] },
      packets: [packet({ file: "add-a-flag.md", title: "Add a --flag", warnings: ["w"] })],
      runs: [],
    });
    expect(items).toHaveLength(1);
    const [item] = items;
    expect(item.key).toBe("add-a-flag");
    expect(item.stage).toBe("draft");
    expect(item.idea).toMatchObject({ path: ".factory/ideas/add-a-flag.md" });
    expect(item.parts).toEqual([
      expect.objectContaining({
        file: "add-a-flag.md",
        path: ".factory/packets/add-a-flag.md",
        title: "Add a --flag",
        issue: null,
        part: 1,
        of: 1,
        lint: { missing: [], warnings: ["w"] },
        run: null,
      }),
    ]);
  });

  it("puts a posted draft from an issue <n>.md at stage posted, with that issue as its idea", () => {
    const items = bundles({
      ideas: noIdeas,
      packets: [packet({ file: "12.md", title: "Twelve", issue: 12 })],
      runs: [],
    });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ key: "12", stage: "posted", idea: { number: 12 } });
    expect(items[0].parts[0]).toMatchObject({ issue: 12, run: null });
  });

  it("groups a split's parts under the first part's key, in part order", () => {
    const items = bundles({
      ideas: { local: [local("big.md", "Big", "posted")], issues: [] },
      packets: [
        packet({ file: "big-2.md", title: "Second", issue: 21, part: 2, of: 2 }),
        packet({ file: "big.md", title: "First", issue: 20, part: 1, of: 2 }),
      ],
      runs: [],
    });
    expect(items).toHaveLength(1);
    expect(items[0].key).toBe("big");
    expect(items[0].stage).toBe("posted");
    expect(items[0].parts.map((p) => [p.file, p.issue])).toEqual([
      ["big.md", 20],
      ["big-2.md", 21],
    ]);
  });

  it("is at stage draft while any part of a split has no issue", () => {
    const items = bundles({
      ideas: noIdeas,
      packets: [
        packet({ file: "big.md", issue: 20, part: 1, of: 2 }),
        packet({ file: "big-2.md", part: 2, of: 2 }),
      ],
      runs: [],
    });
    expect(items[0].stage).toBe("draft");
  });

  it("gives a part the newest of its runs, and the item stage built", () => {
    const items = bundles({
      ideas: noIdeas,
      packets: [packet({ file: "12.md", issue: 12 })],
      // newest first, as GET /api/runs returns them
      runs: [
        run(12, "PR_READY", 200, "factory/12-new"),
        run(12, "ESCALATE", 100, "factory/12-old"),
      ],
    });
    expect(items).toHaveLength(1);
    expect(items[0].stage).toBe("built");
    expect(items[0].parts[0].run).toMatchObject({
      state: "PR_READY",
      reasons: [],
      cost: 1.5,
      branch: "factory/12-new",
      prs: `https://github.com/o/r/pulls?q=${encodeURIComponent("is:pr head:factory/12-new")}`,
    });
  });

  it("makes a run whose issue matches no draft an item of its own, keyed by the issue", () => {
    const items = bundles({
      ideas: noIdeas,
      packets: [packet({ file: "12.md", issue: 12 })],
      runs: [run(30, "ESCALATE", 300), run(12, "PR_READY", 200), run(30, "NO_OP", 100)],
    });
    expect(items.map((i) => i.key)).toEqual(["12", "30"]);
    const other = find("30", items);
    expect(other.stage).toBe("built");
    expect(other.idea).toMatchObject({ number: 30, title: "Issue 30", url: `${URL}/30` });
    expect(other.parts).toHaveLength(1);
    expect(other.parts[0]).toMatchObject({ file: null, issue: 30, run: { state: "ESCALATE" } });
  });
});

/** @param {number} number @param {string} state @param {string} headRefName */
const pr = (number, state, headRefName) => ({
  number,
  title: `PR ${number}`,
  url: `https://github.com/o/r/pull/${number}`,
  state,
  headRefName,
});

describe("bundles with PRs", () => {
  it("joins a PR to a part by its run's branch", () => {
    const items = bundles({
      ideas: noIdeas,
      packets: [packet({ file: "12.md", issue: 12 })],
      runs: [run(12, "PR_READY", 200, "factory/12-new")],
      // a newer PR from another factory/12- branch loses to the run's own branch
      prs: [pr(50, "OPEN", "factory/12-other"), pr(40, "OPEN", "factory/12-new")],
    });
    expect(items[0].parts[0].pr).toEqual({
      number: 40,
      url: "https://github.com/o/r/pull/40",
      state: "OPEN",
    });
    expect(items[0].stage).toBe("built");
  });

  it("joins a PR by factory/<issue>- when no PR is from the run's branch", () => {
    const items = bundles({
      ideas: noIdeas,
      packets: [packet({ file: "12.md", issue: 12 })],
      runs: [run(12, "PR_READY", 200, "factory/12-here")],
      prs: [pr(41, "OPEN", "factory/12-elsewhere"), pr(42, "OPEN", "factory/120-not-this")],
    });
    expect(items[0].parts[0].pr).toMatchObject({ number: 41 });
  });

  it("takes the newest of two PRs from the run's branch", () => {
    const items = bundles({
      ideas: noIdeas,
      packets: [packet({ file: "12.md", issue: 12 })],
      runs: [run(12, "PR_READY", 200, "factory/12-x")],
      prs: [pr(40, "CLOSED", "factory/12-x"), pr(45, "OPEN", "factory/12-x")],
    });
    expect(items[0].parts[0].pr).toMatchObject({ number: 45, state: "OPEN" });
  });

  it("gives a part with a run and no PR pr null, keeping the search link", () => {
    const items = bundles({
      ideas: noIdeas,
      packets: [packet({ file: "12.md", issue: 12 })],
      runs: [run(12, "PR_READY", 200, "factory/12-x")],
      prs: [pr(40, "OPEN", "factory/13-x")],
    });
    expect(items[0].parts[0].pr).toBeNull();
    expect(items[0].parts[0].run.prs).toContain("pulls?q=");
    expect(items[0].stage).toBe("built");
  });

  it("is at stage merged when every part's PR is merged, and not when only some are", () => {
    const packets = [
      packet({ file: "big.md", issue: 20, part: 1, of: 2 }),
      packet({ file: "big-2.md", issue: 21, part: 2, of: 2 }),
    ];
    const runs = [run(21, "PR_READY", 200), run(20, "PR_READY", 100)];
    const all = bundles({
      ideas: noIdeas,
      packets,
      runs,
      prs: [pr(31, "MERGED", "factory/21-x"), pr(30, "MERGED", "factory/20-x")],
    });
    expect(all[0].stage).toBe("merged");
    const some = bundles({
      ideas: noIdeas,
      packets,
      runs,
      prs: [pr(31, "OPEN", "factory/21-x"), pr(30, "MERGED", "factory/20-x")],
    });
    expect(some[0].stage).toBe("built");
    expect(some[0].parts.map((p) => p.pr?.state)).toEqual(["MERGED", "OPEN"]);
  });

  it("is at stage merged for a run with no draft here whose PR is merged", () => {
    const items = bundles({
      ideas: noIdeas,
      packets: [],
      runs: [run(30, "PR_READY", 100)],
      prs: [pr(60, "MERGED", "factory/30-x")],
    });
    expect(items[0]).toMatchObject({ key: "30", stage: "merged" });
  });

  it("makes a split draft one bundle: its parts, their issues, runs and PRs", () => {
    const items = bundles({
      ideas: noIdeas,
      packets: [
        packet({ file: "5-3.md", title: "Third", issue: 7, part: 3, of: 3 }),
        packet({ file: "5.md", title: "First", issue: 5, part: 1, of: 3 }),
        packet({ file: "5-2.md", title: "Second", issue: 6, part: 2, of: 3 }),
      ],
      runs: [run(7, "PR_READY", 300), run(6, "PR_READY", 200), run(5, "PR_READY", 100)],
      prs: [
        pr(12, "OPEN", "factory/7-x"),
        pr(11, "OPEN", "factory/6-x"),
        pr(10, "OPEN", "factory/5-x"),
      ],
    });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ key: "5", stage: "built", idea: { number: 5 } });
    expect(items[0].parts.map((p) => [p.file, p.issue, p.run?.state, p.pr?.number])).toEqual([
      ["5.md", 5, "PR_READY", 10],
      ["5-2.md", 6, "PR_READY", 11],
      ["5-3.md", 7, "PR_READY", 12],
    ]);
    for (const ref of ["5", "6", "7", "5-3.md"]) expect(findBundle(items, ref)?.key).toBe("5");
  });
});

describe("listedBundles", () => {
  it("leaves out the merged items and keeps the rest in order", () => {
    const items = bundles({
      ideas: { local: [local("add-a-flag.md", "Add a flag")], issues: [] },
      packets: [packet({ file: "12.md", issue: 12 }), packet({ file: "13.md", issue: 13 })],
      runs: [run(13, "PR_READY", 200), run(12, "PR_READY", 100)],
      prs: [pr(71, "OPEN", "factory/13-x"), pr(70, "MERGED", "factory/12-x")],
    });
    expect(items.map((i) => [i.key, i.stage])).toEqual([
      ["12", "merged"],
      ["13", "built"],
      ["add-a-flag", "idea"],
    ]);
    expect(listedBundles(items).map((i) => i.key)).toEqual(["13", "add-a-flag"]);
  });
});

describe("prsUrl", () => {
  it("searches the repository's PRs for the run's branch", () => {
    expect(prsUrl(run(5, "PR_READY", 1, "factory/5-thing"))).toBe(
      "https://github.com/o/r/pulls?q=is%3Apr%20head%3Afactory%2F5-thing",
    );
  });

  it("is null without the issue's URL or a branch", () => {
    expect(prsUrl({ ...run(5, "PR_READY", 1), branch: null })).toBeNull();
    expect(prsUrl({ ...run(5, "PR_READY", 1), issue: null })).toBeNull();
  });
});

describe("findBundle", () => {
  const items = bundles({
    ideas: { local: [local("add-a-flag.md", "Add a flag", "posted")], issues: [] },
    packets: [
      packet({ file: "add-a-flag.md", issue: 20, of: 2 }),
      packet({ file: "add-a-flag-2.md", issue: 21, part: 2, of: 2 }),
      packet({ file: "30.md", issue: 30 }),
    ],
    runs: [],
  });

  it("finds an item by its key, a part's draft file or a part's issue", () => {
    expect(findBundle(items, "add-a-flag")?.key).toBe("add-a-flag");
    expect(findBundle(items, "add-a-flag-2.md")?.key).toBe("add-a-flag");
    expect(findBundle(items, "21")?.key).toBe("add-a-flag");
    expect(findBundle(items, "30.md")?.key).toBe("30");
    expect(findBundle(items, "30")?.key).toBe("30");
  });

  it("finds an open issue with no draft by its number, and nothing for an unknown ref", () => {
    const withIssue = bundles({
      ideas: { local: [], issues: [{ number: 44, title: "An issue", url: `${URL}/44` }] },
      packets: [],
      runs: [],
    });
    expect(findBundle(withIssue, "44")?.stage).toBe("idea");
    expect(findBundle(items, "nothing-here")).toBeUndefined();
    expect(findBundle(items, "99")).toBeUndefined();
    expect(findBundle(items, undefined)).toBeUndefined();
  });
});

describe("stageCounts and bundlesAt", () => {
  const items = bundles({
    ideas: { local: [local("one.md", "One"), local("two.md", "Two")], issues: [] },
    packets: [packet({ file: "5.md", issue: 5 }), packet({ file: "draft-only.md" })],
    runs: [],
    prs: [pr(9, "MERGED", "factory/5-x")],
  });

  it("counts the items at each stage", () => {
    expect(stageCounts(items)).toEqual({ idea: 2, draft: 1, posted: 0, built: 0, merged: 1 });
  });

  it("keeps the items at the chosen stages, all but merged by default", () => {
    expect(bundlesAt(items, DEFAULT_STAGES).map((i) => i.key)).toEqual([
      "draft-only",
      "one",
      "two",
    ]);
    expect(bundlesAt(items, ["merged"]).map((i) => i.key)).toEqual(["5"]);
    expect(bundlesAt(items, DEFAULT_STAGES)).toEqual(listedBundles(items));
  });
});
