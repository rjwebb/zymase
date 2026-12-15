// @ts-check
import { describe, expect, it } from "vitest";
import {
  archivedBundles,
  archiveTargetOf,
  brainstormFields,
  brainstormLabel,
  brainstormOpts,
  brainstormTarget,
  bundles,
  bundlesAt,
  byUpdated,
  DEFAULT_STAGES,
  draftLabel,
  findBundle,
  imagesFromIssue,
  listedBundles,
  mergedBundles,
  prsUrl,
  STAGES,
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

describe("draftLabel", () => {
  it("says Draft, or Overwrite and draft again, while the idea is saved", () => {
    expect(draftLabel({ again: false, ideaDirty: false })).toBe("Draft");
    expect(draftLabel({ again: true, ideaDirty: false })).toBe("Overwrite and draft again");
  });
  it("says Save and draft while the idea has unsaved edits", () => {
    expect(draftLabel({ again: false, ideaDirty: true })).toBe("Save and draft");
    expect(draftLabel({ again: true, ideaDirty: true })).toBe("Save and draft");
  });
});

describe("brainstorm", () => {
  /** @param {any} bundle */
  const target = (bundle) => brainstormTarget(bundle);
  const localIdea = { kind: "local", file: "x.md", path: ".factory/ideas/x.md" };

  it("offers a brainstorm of a local idea at the idea stage only", () => {
    expect(target({ stage: "idea", idea: localIdea })).toBe(".factory/ideas/x.md");
    expect(target({ stage: "idea", idea: { kind: "issue", number: 12 } })).toBeNull();
    expect(target({ stage: "draft", idea: localIdea })).toBeNull();
    expect(target({ stage: "idea", idea: null })).toBeNull();
  });

  it("takes model, effort and budget, and says when it saves the idea first", () => {
    expect(brainstormFields().map((f) => f.name)).toEqual(["model", "effort", "budget"]);
    expect(brainstormOpts({ model: "", effort: "high", budget: "3" })).toEqual({
      effort: "high",
      budget: "3",
    });
    expect(brainstormOpts({})).toEqual({ budget: "10" });
    expect(brainstormLabel({ ideaDirty: false })).toBe("Brainstorm");
    expect(brainstormLabel({ ideaDirty: true })).toBe("Save and brainstorm");
  });
});

describe("imagesFromIssue", () => {
  it("names the issue of a draft of an issue, and null for a draft of an idea", () => {
    expect(imagesFromIssue("12.md")).toBe(12);
    expect(imagesFromIssue("12-2.md")).toBe(12);
    expect(imagesFromIssue("some-idea.md")).toBeNull();
    expect(imagesFromIssue("some-idea-2.md")).toBeNull();
    expect(imagesFromIssue("fix-404.md")).toBeNull();
  });
});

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

  it("carries the image counts of a local idea and each draft, 0 when not given", () => {
    const items = bundles({
      ideas: {
        local: [{ ...local("add-a-flag.md", "Add a flag", "draft"), images: 2 }],
        issues: [],
      },
      packets: [
        { ...packet({ file: "add-a-flag.md", part: 1, of: 2 }), images: 3 },
        packet({ file: "add-a-flag-2.md", part: 2, of: 2 }),
      ],
      runs: [],
    });
    expect(items).toHaveLength(1);
    expect(items[0].idea).toMatchObject({ kind: "local", images: 2 });
    expect(items[0].parts.map((p) => [p.file, p.images])).toEqual([
      ["add-a-flag.md", 3],
      ["add-a-flag-2.md", 0],
    ]);
    const bare = bundles({
      ideas: { local: [local("x.md", "X")], issues: [] },
      packets: [],
      runs: [],
    });
    expect(bare[0].idea).toMatchObject({ images: 0 });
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

  it("carries a draft's blockedBy onto its part, [] when it has none", () => {
    const items = bundles({
      ideas: noIdeas,
      packets: [
        packet({ file: "big.md", issue: 20, part: 1, of: 2 }),
        packet({ file: "big-2.md", part: 2, of: 2, blockedBy: [20, 7] }),
      ],
      runs: [run(30, "PR_READY", 1)],
    });
    expect(find("big", items)?.parts.map((p) => p.blockedBy)).toEqual([[], [20, 7]]);
    expect(find("30", items)?.parts[0].blockedBy).toEqual([]);
  });

  it("carries a draft's scope and blockedByParts onto its part, [] when it has none", () => {
    const items = bundles({
      ideas: noIdeas,
      packets: [
        packet({ file: "big.md", part: 1, of: 2, scope: ["lib/a.mjs", "lib/b.mjs"] }),
        packet({ file: "big-2.md", part: 2, of: 2, blockedByParts: [1] }),
      ],
      runs: [run(30, "PR_READY", 1)],
    });
    const parts = find("big", items)?.parts;
    expect(parts?.map((p) => p.scope)).toEqual([["lib/a.mjs", "lib/b.mjs"], []]);
    expect(parts?.map((p) => p.blockedByParts)).toEqual([[], [1]]);
    expect(find("30", items)?.parts[0]).toMatchObject({ scope: [], blockedByParts: [] });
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
      createdAt: null,
      updatedAt: null,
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
    expect(stageCounts(items)).toEqual({
      idea: 2,
      draft: 1,
      posted: 0,
      built: 0,
      merged: 1,
      archived: 0,
    });
  });

  it("keeps the items at the chosen stages, all but merged and archived by default", () => {
    expect(DEFAULT_STAGES).toEqual(["idea", "draft", "posted", "built"]);
    expect(bundlesAt(items, DEFAULT_STAGES).map((i) => i.key)).toEqual([
      "draft-only",
      "one",
      "two",
    ]);
    expect(bundlesAt(items, ["merged"]).map((i) => i.key)).toEqual(["5"]);
    expect(bundlesAt(items, DEFAULT_STAGES)).toEqual(listedBundles(items));
  });
});

describe("bundles by bundle ID", () => {
  const ID = "0f3a9c1e-2b4d-4e6f-8a1b-3c5d7e9f1a2b";
  const OTHER = "11111111-2222-4333-8444-555555555555";
  /** @param {string} id @param {Partial<import("../ui/src/work.mjs").BundleRecord>} [r] */
  const record = (id, r = {}) => ({
    id,
    created: "2026-01-01T00:00:00.000Z",
    idea: null,
    packets: [],
    issues: [],
    logs: [],
    images: [],
    runs: [],
    branches: [],
    worktrees: [],
    prs: [],
    ...r,
  });

  it("groups drafts with the same ID, and a run carrying it, into one bundle with that id", () => {
    const items = bundles({
      ideas: noIdeas,
      packets: [
        packet({ file: "a.md", title: "A", issue: 5, bundle: ID }),
        packet({ file: "b.md", title: "B", bundle: ID }),
      ],
      runs: [{ ...run(5, "PR_READY", 10), bundle: ID }],
    });
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe(ID);
    expect(items[0].key).toBe(ID);
    expect(items[0].parts.map((p) => p.file)).toEqual(["a.md", "b.md"]);
    expect(items[0].parts[0].run?.dir).toBe("5-10");
    expect(items[0].stage).toBe("built");
  });

  it("joins a PR whose branch is in the record, or whose branch carries id8", () => {
    const prs = [
      { number: 30, title: "x", url: "u30", state: "OPEN", headRefName: "own-branch" },
      { number: 31, title: "y", url: "u31", state: "OPEN", headRefName: "factory/6-11111111-y" },
    ];
    const items = bundles({
      ideas: noIdeas,
      packets: [
        packet({ file: "a.md", title: "A", issue: 5, bundle: ID }),
        packet({ file: "c.md", title: "C", issue: 6, bundle: OTHER }),
      ],
      runs: [],
      prs,
      records: [record(ID, { branches: ["own-branch"] }), record(OTHER)],
    });
    expect(items.find((b) => b.id === ID)?.parts[0].pr?.number).toBe(30);
    expect(items.find((b) => b.id === OTHER)?.parts[0].pr?.number).toBe(31);
  });

  it("joins a PR whose number is in the record", () => {
    const items = bundles({
      ideas: noIdeas,
      packets: [packet({ file: "a.md", title: "A", issue: 5, bundle: ID })],
      runs: [],
      prs: [{ number: 40, title: "x", url: "u40", state: "MERGED", headRefName: "elsewhere" }],
      records: [record(ID, { prs: [40] })],
    });
    expect(items[0].parts[0].pr).toEqual({
      number: 40,
      url: "u40",
      state: "MERGED",
      createdAt: null,
      updatedAt: null,
    });
    expect(items[0].stage).toBe("merged");
  });

  it("gives a bundle for a record alone", () => {
    const items = bundles({
      ideas: noIdeas,
      packets: [],
      runs: [],
      records: [record(ID, { idea: { description: "Do a thing" } })],
    });
    expect(items).toEqual([expect.objectContaining({ key: ID, id: ID, parts: [], stage: "idea" })]);
  });

  it("puts a local idea whose file has an ID in that bundle", () => {
    const items = bundles({
      ideas: {
        local: [{ ...local("some-idea.md", "Some idea", "draft"), bundle: ID }],
        issues: [],
      },
      packets: [packet({ file: "other-name.md", title: "A", bundle: ID })],
      runs: [],
    });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: ID, idea: { kind: "local", file: "some-idea.md" } });
  });

  it("groups artifacts with no ID as before, with a null id", () => {
    const items = bundles({
      ideas: noIdeas,
      packets: [packet({ file: "a.md", title: "A" }), packet({ file: "b.md", title: "B" })],
      runs: [],
      records: [record(ID)],
    });
    expect(find("a", items)).toMatchObject({ id: null });
    expect(find("b", items)).toMatchObject({ id: null });
  });

  it("finds a bundle by its ID, and still by a file or issue", () => {
    const items = bundles({
      ideas: noIdeas,
      packets: [packet({ file: "a.md", title: "A", issue: 5, bundle: ID })],
      runs: [],
    });
    expect(findBundle(items, ID)?.id).toBe(ID);
    expect(findBundle(items, "a.md")?.id).toBe(ID);
    expect(findBundle(items, "a")?.id).toBe(ID);
    expect(findBundle(items, "5")?.id).toBe(ID);
  });

  it("leaves out a record minted for an issue that a draft in another bundle was posted as", () => {
    const branch = `factory/44-${OTHER.slice(0, 8)}-x`;
    const items = bundles({
      ideas: noIdeas,
      packets: [packet({ file: "a-2.md", title: "A", issue: 44, part: 2, of: 2, bundle: ID })],
      runs: [{ ...run(44, "PR_READY", 10, branch), bundle: OTHER }],
      prs: [pr(49, "MERGED", branch)],
      records: [
        record(ID, { packets: [".factory/packets/a-2.md"], issues: [44] }),
        record(OTHER, {
          idea: { issue: 44 },
          runs: [".factory/runs/44-10"],
          branches: [branch],
          prs: [49],
        }),
      ],
    });
    expect(items.map((b) => b.id)).toEqual([ID]);
    expect(items[0].parts[0].run?.dir).toBe("44-10");
    expect(items[0].parts[0].pr).toMatchObject({ number: 49, state: "MERGED" });
    expect(items[0].stage).toBe("merged");
  });

  const ARCHIVED = "2026-12-02T00:00:00.000Z";

  it("puts a bundle whose record is archived at stage archived, over merged and built", () => {
    const merged = bundles({
      ideas: noIdeas,
      packets: [packet({ file: "a.md", title: "A", issue: 5, bundle: ID })],
      runs: [],
      prs: [{ number: 40, title: "x", url: "u40", state: "MERGED", headRefName: "elsewhere" }],
      records: [record(ID, { prs: [40], archived: ARCHIVED })],
    });
    expect(merged[0]).toMatchObject({ id: ID, stage: "archived", archived: ARCHIVED });
    const built = bundles({
      ideas: noIdeas,
      packets: [packet({ file: "a.md", title: "A", issue: 5, bundle: ID })],
      runs: [{ ...run(5, "PR_READY", 10), bundle: ID }],
      records: [record(ID, { archived: ARCHIVED })],
    });
    expect(built[0]).toMatchObject({ id: ID, stage: "archived", archived: ARCHIVED });
    const unarchived = bundles({
      ideas: noIdeas,
      packets: [packet({ file: "a.md", title: "A", issue: 5, bundle: ID })],
      runs: [{ ...run(5, "PR_READY", 10), bundle: ID }],
      records: [record(ID, { archived: null })],
    });
    expect(unarchived[0]).toMatchObject({ stage: "built", archived: null });
  });

  it("carries the record's draft time and cost onto the bundle, null when it has none", () => {
    const draft = { cost: 1.2, ms: 240_000 };
    const withDraft = bundles({
      ideas: noIdeas,
      packets: [packet({ file: "a.md", title: "A", bundle: ID })],
      runs: [],
      records: [record(ID, { draft })],
    });
    expect(withDraft[0].draft).toEqual(draft);
    const without = bundles({
      ideas: noIdeas,
      packets: [packet({ file: "a.md", title: "A", bundle: ID })],
      runs: [],
      records: [record(ID)],
    });
    expect(without[0].draft).toBeNull();
  });

  it("archives an issue bundle through a record whose idea is the issue", () => {
    const items = bundles({
      ideas: { local: [], issues: [{ number: 7, title: "Fix it", url: `${URL}/7` }] },
      packets: [],
      runs: [],
      records: [record(ID, { idea: { issue: 7 }, archived: ARCHIVED })],
    });
    expect(items).toEqual([
      expect.objectContaining({
        key: ID,
        id: ID,
        stage: "archived",
        idea: expect.objectContaining({ kind: "issue", number: 7, title: "Fix it" }),
      }),
    ]);
  });

  it("leaves archived bundles off the list and the default stages, and counts them", () => {
    const items = bundles({
      ideas: { local: [local("one.md", "One")], issues: [] },
      packets: [],
      runs: [],
      records: [record(ID, { idea: { description: "Do a thing" }, archived: ARCHIVED })],
    });
    expect(items.map((i) => [i.key, i.stage])).toEqual([
      ["one", "idea"],
      [ID, "archived"],
    ]);
    expect(STAGES.at(-1)).toBe("archived");
    expect(DEFAULT_STAGES).not.toContain("archived");
    expect(listedBundles(items).map((i) => i.key)).toEqual(["one"]);
    expect(bundlesAt(items, DEFAULT_STAGES).map((i) => i.key)).toEqual(["one"]);
    expect(bundlesAt(items, ["archived"]).map((i) => i.key)).toEqual([ID]);
    expect(stageCounts(items)).toMatchObject({ idea: 1, archived: 1 });
  });
});

describe("bundle times", () => {
  const ID = "0f3a9c1e-2b4d-4e6f-8a1b-3c5d7e9f1a2b";
  const CREATED = "2026-01-01T00:00:00.000Z";
  const record = {
    id: ID,
    created: CREATED,
    idea: null,
    packets: [],
    issues: [],
    runs: [],
    branches: [],
    prs: [],
  };

  it("takes created from the record and updated from the latest file time", () => {
    const items = bundles({
      ideas: { local: [{ ...local("x.md", "X"), bundle: ID, modifiedAt: 1000 }], issues: [] },
      packets: [packet({ file: "x.md", issue: 5, bundle: ID, modifiedAt: 2000 })],
      runs: [run(5, "PR_READY", 3000)],
      records: [record],
    });
    expect(items).toHaveLength(1);
    expect(items[0].created).toBe(Date.parse(CREATED));
    expect(items[0].updated).toBe(3000);
    expect(items[0].parts[0].modifiedAt).toBe(2000);
    expect(items[0].idea).toMatchObject({ kind: "local", modifiedAt: 1000 });
  });

  it("falls back to the oldest file time for created when there is no record", () => {
    const items = bundles({
      ideas: { local: [{ ...local("x.md", "X"), modifiedAt: 5000 }], issues: [] },
      packets: [packet({ file: "x.md", modifiedAt: 4000 })],
      runs: [],
    });
    expect(items).toHaveLength(1);
    expect(items[0].created).toBe(4000);
    expect(items[0].updated).toBe(5000);
  });

  it("takes created from a draft alone, and falls back when the record has no created", () => {
    const [alone] = bundles({
      ideas: noIdeas,
      packets: [packet({ file: "y.md", modifiedAt: 4000 })],
      runs: [],
    });
    expect(alone.created).toBe(4000);
    expect(alone.updated).toBe(4000);
    const [recorded] = bundles({
      ideas: noIdeas,
      packets: [packet({ file: "y.md", bundle: ID, modifiedAt: 4000 })],
      runs: [],
      records: [{ ...record, created: undefined }],
    });
    expect(recorded.created).toBe(4000);
  });

  it("puts the issues' and PRs' GitHub times on the idea and the parts", () => {
    const times = { createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-02T00:00:00Z" };
    const items = bundles({
      ideas: {
        local: [],
        issues: [{ number: 7, title: "Fix it", url: `${URL}/7`, ...times }],
        issueTimes: { 7: times, 12: times },
      },
      packets: [packet({ file: "12.md", issue: 12 }), packet({ file: "13.md", issue: 13 })],
      runs: [run(12, "PR_READY", 200, "factory/12-new")],
      prs: [{ ...pr(40, "OPEN", "factory/12-new"), ...times }],
    });
    expect(find("7", items).idea).toMatchObject({ kind: "issue", number: 7, ...times });
    const part = find("12", items).parts[0];
    expect(part).toMatchObject({
      issueCreatedAt: times.createdAt,
      issueUpdatedAt: times.updatedAt,
    });
    expect(part.pr).toEqual({
      number: 40,
      url: "https://github.com/o/r/pull/40",
      state: "OPEN",
      ...times,
    });
    expect(find("12", items).idea).toMatchObject({ kind: "issue", number: 12, ...times });
    // a closed issue is not in the copy: its times are unknown
    const unknown = find("13", items);
    expect(unknown.parts[0]).toMatchObject({ issueCreatedAt: null, issueUpdatedAt: null });
    expect(unknown.idea).toMatchObject({ createdAt: null, updatedAt: null });
    expect(unknown.updated).toBe(null);
    expect(find("12", items).updated).toBe(Date.parse(times.updatedAt));
  });

  it("counts a PR's updatedAt in updated, and byUpdated then lists its bundle first", () => {
    const prUpdated = "2026-03-01T00:00:00Z";
    const items = bundles({
      ideas: noIdeas,
      packets: [
        packet({ file: "12.md", issue: 12, modifiedAt: Date.parse("2026-01-01T00:00:00Z") }),
        packet({ file: "20.md", issue: 20, modifiedAt: Date.parse("2026-02-01T00:00:00Z") }),
      ],
      runs: [],
      prs: [
        {
          ...pr(40, "OPEN", "factory/12-x"),
          createdAt: "2026-01-02T00:00:00Z",
          updatedAt: prUpdated,
        },
      ],
    });
    const older = find("12", items);
    expect(older.updated).toBe(Date.parse(prUpdated));
    expect(older.created).toBe(Date.parse("2026-01-01T00:00:00Z"));
    expect(byUpdated(items).map((x) => x.key)).toEqual(["12", "20"]);
  });

  it("leaves created and updated null when no time is known", () => {
    const items = bundles({
      ideas: { local: [], issues: [{ number: 3, title: "An idea", url: `${URL}/3` }] },
      packets: [],
      runs: [],
    });
    expect(items).toHaveLength(1);
    expect(items[0].created).toBeNull();
    expect(items[0].updated).toBeNull();
  });
});

describe("byUpdated", () => {
  /** @param {string} key @param {number | null} updated */
  const b = (key, updated) =>
    /** @type {import("../ui/src/work.mjs").Bundle} */ ({
      key,
      id: null,
      idea: null,
      parts: [],
      stage: "idea",
      archived: null,
      created: null,
      updated,
    });

  it("puts the newest first and null last, keeping the order of ties", () => {
    const list = [b("a", 1), b("n1", null), b("b", 3), b("c", 2), b("d", 3), b("n2", null)];
    expect(byUpdated(list).map((x) => x.key)).toEqual(["b", "d", "c", "a", "n1", "n2"]);
    expect(list.map((x) => x.key)).toEqual(["a", "n1", "b", "c", "d", "n2"]);
  });
});

describe("mergedBundles", () => {
  const ID = "0f3a9c1e-2b4d-4e6f-8a1b-3c5d7e9f1a2b";
  const record = {
    id: ID,
    created: "2026-01-01T00:00:00.000Z",
    idea: null,
    packets: [],
    issues: [],
    logs: [],
    images: [],
    runs: [],
    branches: [],
    worktrees: [],
    prs: [70],
    archived: "2026-12-02T00:00:00.000Z",
  };
  const items = bundles({
    ideas: noIdeas,
    packets: [
      packet({ file: "10.md", issue: 10 }),
      packet({ file: "11.md", issue: 11 }),
      packet({ file: "big.md", issue: 20, part: 1, of: 2 }),
      packet({ file: "big-2.md", issue: 21, part: 2, of: 2 }),
      packet({ file: "half.md", issue: 30, part: 1, of: 2 }),
      packet({ file: "half-2.md", issue: 31, part: 2, of: 2 }),
      packet({ file: "gone.md", issue: 40, bundle: ID }),
      packet({ file: "open.md", issue: 50 }),
    ],
    runs: [
      run(10, "PR_READY", 100),
      run(11, "PR_READY", 400),
      run(20, "PR_READY", 200),
      run(21, "PR_READY", 300),
      run(30, "PR_READY", 500),
      run(31, "PR_READY", 600),
      { ...run(40, "PR_READY", 700), bundle: ID },
      run(50, "PR_READY", 800),
    ],
    prs: [
      pr(60, "MERGED", "factory/10-x"),
      pr(61, "MERGED", "factory/11-x"),
      pr(62, "MERGED", "factory/20-x"),
      pr(63, "MERGED", "factory/21-x"),
      pr(64, "MERGED", "factory/30-x"),
      pr(65, "OPEN", "factory/31-x"),
      pr(70, "MERGED", "factory/40-x"),
      pr(71, "OPEN", "factory/50-x"),
    ],
    records: [record],
  });

  it("keeps only the bundles whose every part's PR is merged, newest first", () => {
    const merged = mergedBundles(items);
    expect(merged.map((b) => b.key)).toEqual(["11", "big", "10"]);
    expect(merged.every((b) => b.parts.every((p) => p.pr?.state === "MERGED"))).toBe(true);
  });

  it("leaves out a split with one part merged and an archived bundle whose PRs are merged", () => {
    const merged = mergedBundles(items);
    expect(find("half", items)?.stage).toBe("built");
    expect(merged.map((b) => b.key)).not.toContain("half");
    expect(items.find((b) => b.id === ID)?.stage).toBe("archived");
    expect(merged.some((b) => b.id === ID)).toBe(false);
  });

  it("is empty with no merged PRs, and leaves the list as it was", () => {
    const none = bundles({ ideas: noIdeas, packets: [], runs: [run(10, "PR_READY", 1)] });
    expect(mergedBundles(none)).toEqual([]);
    const before = items.map((b) => b.key);
    mergedBundles(items);
    expect(items.map((b) => b.key)).toEqual(before);
  });
});

describe("archivedBundles", () => {
  const OLD = "0f3a9c1e-2b4d-4e6f-8a1b-3c5d7e9f1a2b";
  const NEW = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
  /** @param {string} id @param {string} archived @param {number[]} prs */
  const record = (id, archived, prs) => ({
    id,
    created: "2026-01-01T00:00:00.000Z",
    idea: null,
    packets: [],
    issues: [],
    logs: [],
    images: [],
    runs: [],
    branches: [],
    worktrees: [],
    prs,
    archived,
  });
  const items = bundles({
    ideas: noIdeas,
    packets: [
      packet({ file: "10.md", issue: 10 }),
      packet({ file: "old.md", issue: 40, bundle: OLD }),
      packet({ file: "new.md", issue: 41, bundle: NEW }),
      packet({ file: "open.md", issue: 50 }),
    ],
    runs: [
      run(10, "PR_READY", 100),
      // The bundle archived first was updated last.
      { ...run(40, "PR_READY", 900), bundle: OLD },
      { ...run(41, "PR_READY", 200), bundle: NEW },
      run(50, "PR_READY", 800),
    ],
    prs: [
      pr(60, "MERGED", "factory/10-x"),
      pr(70, "MERGED", "factory/40-x"),
      pr(71, "OPEN", "factory/41-x"),
      pr(72, "OPEN", "factory/50-x"),
    ],
    records: [
      record(OLD, "2026-12-01T00:00:00.000Z", [70]),
      record(NEW, "2026-12-03T00:00:00.000Z", [71]),
    ],
  });

  it("keeps only the archived bundles, one whose PRs are all merged included", () => {
    const archived = archivedBundles(items);
    expect(archived.map((b) => b.id)).toEqual([NEW, OLD]);
    expect(archived.every((b) => b.stage === "archived")).toBe(true);
    expect(items.find((b) => b.id === OLD)?.parts.every((p) => p.pr?.state === "MERGED")).toBe(
      true,
    );
    expect(archived.map((b) => b.key)).not.toContain("10");
    expect(archived.map((b) => b.key)).not.toContain("open");
    expect(mergedBundles(items).map((b) => b.key)).toEqual(["10"]);
  });

  it("orders them newest archived first, whatever their updated order", () => {
    expect(byUpdated(archivedBundles(items)).map((b) => b.id)).toEqual([OLD, NEW]);
    expect(archivedBundles(items).map((b) => b.id)).toEqual([NEW, OLD]);
  });

  it("is empty with none archived, and leaves the list as it was", () => {
    const none = bundles({ ideas: noIdeas, packets: [], runs: [run(10, "PR_READY", 1)] });
    expect(archivedBundles(none)).toEqual([]);
    const before = items.map((b) => b.key);
    archivedBundles(items);
    expect(items.map((b) => b.key)).toEqual(before);
  });
});

describe("archiveTargetOf", () => {
  it("names a bundle by its ID, an issue bundle with none by its issue, others not at all", () => {
    expect(
      archiveTargetOf(/** @type {any} */ ({ id: "abc", idea: { kind: "issue", number: 5 } })),
    ).toEqual({ id: "abc" });
    expect(archiveTargetOf(/** @type {any} */ ({ idea: { kind: "issue", number: 5 } }))).toEqual({
      issue: 5,
    });
    expect(archiveTargetOf(/** @type {any} */ ({ idea: { kind: "local", file: "a.md" } }))).toBe(
      null,
    );
    expect(archiveTargetOf(/** @type {any} */ ({ idea: null }))).toBe(null);
  });
});
