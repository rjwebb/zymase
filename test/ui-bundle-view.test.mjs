// @ts-check
import { describe, expect, it } from "vitest";
import {
  buildAllPlan,
  bundleJobs,
  bundleSummary,
  canBuildAll,
  partJobs,
  partNext,
  partStatus,
  partStep,
  partWaitsOn,
  postingParts,
  shortId,
  stageCounts,
} from "../ui/src/bundle-view.mjs";

/** @param {Partial<import("../ui/src/work.mjs").Part>} p */
const part = (p) =>
  /** @type {import("../ui/src/work.mjs").Part} */ ({
    file: `x-${p.part ?? 1}.md`,
    path: `.factory/packets/x-${p.part ?? 1}.md`,
    title: "a part",
    issue: null,
    issueUrl: null,
    issueCreatedAt: null,
    issueUpdatedAt: null,
    part: 1,
    of: 2,
    lint: null,
    run: null,
    pr: null,
    images: 0,
    modifiedAt: null,
    blockedBy: [],
    blockedByParts: [],
    scope: [],
    ...p,
  });

/** @param {import("../ui/src/work.mjs").Part[]} parts @param {object} [extra] */
const bundle = (parts, extra = {}) =>
  /** @type {any} */ ({
    key: "b",
    id: "84284969-6804-4c45-8c96-d9d33e22fe49",
    stage: parts.some((p) => p.issue != null) ? "posted" : parts.length ? "draft" : "idea",
    archived: null,
    idea: { kind: "local", title: "t", path: ".factory/ideas/t.md", file: "t.md", text: "" },
    parts,
    ...extra,
  });

/** @param {object} j */
const job = (j) => /** @type {any} */ ({ id: "1", state: "running", ref: "b", ...j });

const run = /** @type {any} */ ({ state: "ESCALATE", reasons: [], cost: 1, dir: "r" });

describe("partStatus", () => {
  it("labels each stage", () => {
    expect(partStatus(part({}), [], false).label).toBe("draft");
    expect(partStatus(part({}), [], true).label).toBe("drafting");
    expect(partStatus(part({ issue: 5 }), [], false).label).toBe("posted");
    const build = job({ command: "build", target: "5" });
    expect(partStatus(part({ issue: 5 }), [build], false).label).toBe("building");
    expect(partStatus(part({ issue: 5, run }), [], false).label).toBe("run ESCALATE");
    const pr = { number: 9, url: "u", createdAt: null, updatedAt: null };
    expect(partStatus(part({ issue: 5, run, pr: { ...pr, state: "OPEN" } }), [], false).label).toBe(
      "PR open",
    );
    expect(
      partStatus(part({ issue: 5, run, pr: { ...pr, state: "CLOSED" } }), [], false).label,
    ).toBe("PR closed");
    expect(partStatus(part({ issue: 5, pr: { ...pr, state: "MERGED" } }), [], false)).toEqual({
      column: null,
      label: "merged",
    });
  });
});

describe("partStatus in Ready to Build", () => {
  it("labels an unposted part draft and a posted one posted, both in toBuild", () => {
    expect(partStatus(part({}), [], false)).toEqual({ column: "toBuild", label: "draft" });
    expect(partStatus(part({ issue: 5 }), [], false)).toEqual({
      column: "toBuild",
      label: "posted",
    });
  });
});

describe("partWaitsOn", () => {
  it("names unmerged parts and open issues, as parts when the bundle has them", () => {
    const one = part({ part: 1, issue: 164 });
    const two = part({ part: 2, issue: 165, blockedBy: [164, 90, 12] });
    expect(partWaitsOn(two, [one, two], new Set([164, 165, 90]))).toEqual(["part 1 (#164)", "#90"]);
    const draft = part({ part: 2, blockedByParts: [1] });
    expect(partWaitsOn(draft, [part({ part: 1 }), draft], new Set())).toEqual(["part 1"]);
  });

  it("drops a merged or closed part", () => {
    const merged = part({
      part: 1,
      issue: 164,
      pr: { number: 9, url: "u", state: "MERGED", createdAt: null, updatedAt: null },
    });
    const two = part({ part: 2, blockedByParts: [1] });
    expect(partWaitsOn(two, [merged, two], new Set([164]))).toEqual([]);
    expect(partWaitsOn(two, [part({ part: 1, issue: 164 }), two], new Set())).toEqual([]);
  });
});

describe("partNext", () => {
  it("posts a draft, builds a posted part and opens an open PR", () => {
    const posted = part({ issue: 5 });
    const b = bundle([part({}), posted]);
    expect(partNext(part({}), b, [], false)).toBe("post");
    expect(partNext(posted, b, [], false)).toBe("build");
    expect(partNext(part({ issue: 5, run }), b, [], false)).toBe("build");
    const pr = { number: 9, url: "u", state: "OPEN", createdAt: null, updatedAt: null };
    expect(partNext(part({ issue: 5, run, pr }), b, [], false)).toBe("pr");
  });

  it("has none while building or drafting, in a split under review, or archived", () => {
    const posted = part({ issue: 5 });
    const b = bundle([posted]);
    expect(partNext(posted, b, [job({ command: "build", target: "5" })], false)).toBeNull();
    expect(partNext(part({}), bundle([part({})]), [], true)).toBeNull();
    const split = bundle([part({ part: 1 }), part({ part: 2 })]);
    expect(partNext(split.parts[0], split, [], false)).toBeNull();
    expect(partNext(posted, bundle([posted], { stage: "archived" }), [], false)).toBeNull();
  });
});

describe("bundleSummary", () => {
  it("counts the parts, lists the issues and says the next step", () => {
    const one = part({ part: 1, issue: 164 });
    const two = part({ part: 2, issue: 165, blockedBy: [164] });
    expect(bundleSummary(bundle([one, two]), [], [], new Set([164, 165]))).toEqual([
      "2 parts",
      "#164, #165",
      "both posted",
      "next: Build #164",
    ]);
  });

  it("skips a part that waits, and mixes statuses", () => {
    const one = part({ part: 1, issue: 164, run });
    const two = part({ part: 2 });
    expect(bundleSummary(bundle([one, two]), [], [], new Set([164]))).toEqual([
      "2 parts",
      "#164",
      "1 run ESCALATE, 1 draft",
      "next: Build #164 again",
    ]);
  });

  it("says an idea's and a waiting job's next step, and none when archived", () => {
    expect(bundleSummary(bundle([]), [], [], new Set())).toEqual([
      "idea, not drafted yet",
      "next: Draft",
    ]);
    const waiting = job({ command: "draft", state: "waiting" });
    expect(bundleSummary(bundle([]), [waiting], [waiting], new Set())).toEqual([
      "idea · drafting",
      "next: answer its questions",
    ]);
    expect(
      bundleSummary(bundle([part({ issue: 5 })], { stage: "archived" }), [], [], new Set()),
    ).toEqual(["1 part", "#5", "posted"]);
  });

  it("sends a split with nothing posted to its review", () => {
    const split = bundle([part({ part: 1 }), part({ part: 2 })]);
    expect(bundleSummary(split, [], [], new Set()).at(-1)).toBe(
      "next: review the split and post it",
    );
  });
});

describe("stageCounts", () => {
  it("counts the parts at each stage, merged ones at Merged", () => {
    const merged = part({
      issue: 3,
      pr: { number: 9, url: "u", state: "MERGED", createdAt: null, updatedAt: null },
    });
    const counts = stageCounts(bundle([part({ issue: 5 }), merged, part({})]), [], []);
    expect(Object.fromEntries(counts.map((s) => [s.stage, s.count]))).toEqual({
      ideas: 0,
      drafting: 0,
      toBuild: 2,
      building: 0,
      toMerge: 0,
      merged: 1,
    });
    expect(counts.map((s) => s.title).at(-1)).toBe("Merged");
  });

  it("puts a bundle with no parts at Ideas, or Drafting while drafted", () => {
    const at = (/** @type {any[]} */ own) =>
      stageCounts(bundle([]), own, own).find((s) => s.count)?.stage;
    expect(at([])).toBe("ideas");
    expect(at([job({ command: "draft" })])).toBe("drafting");
  });
});

describe("shortId", () => {
  it("shortens a UUID and keeps anything else", () => {
    expect(shortId("84284969-6804-4c45-8c96-d9d33e22fe49")).toBe("84284969");
    expect(shortId("some-key")).toBe("some-key");
  });
});

describe("postingParts", () => {
  const one = part({ part: 1 });
  const two = part({ part: 2 });
  const split = bundle([one, two]);
  /** @param {object} j */
  const post = (j) => job({ command: "post", target: one.path, ...j });

  it("is every part for a post of the whole split", () => {
    expect(postingParts(split, [post({})])).toEqual(new Set([1, 2]));
    expect(postingParts(split, [post({ target: two.file })])).toEqual(new Set([1, 2]));
  });

  it("is only the named parts for a post with parts", () => {
    const waiting = post({ state: "waiting", opts: { yes: true, parts: "2" } });
    expect(postingParts(split, [waiting])).toEqual(new Set([2]));
    expect(postingParts(split, [post({ opts: { parts: "1,2" } })])).toEqual(new Set([1, 2]));
  });

  it("is the one part of a one-part bundle", () => {
    const only = part({ of: 1 });
    const jobs = [job({ command: "post", target: only.path })];
    expect(postingParts(bundle([only]), jobs)).toEqual(new Set([1]));
  });

  it("is empty for a done post, other jobs and another bundle's post", () => {
    expect(postingParts(split, [post({ state: "done" })]).size).toBe(0);
    const others = [post({ command: "check" }), post({ command: "build" })];
    expect(postingParts(split, others).size).toBe(0);
    expect(postingParts(split, [post({ target: ".factory/packets/y-1.md" })]).size).toBe(0);
  });
});

describe("partStep", () => {
  const pr = (state) => ({ number: 9, url: "u", createdAt: null, updatedAt: null, state });

  it("says a draft being posted is posting now", () => {
    const draft = part({});
    const jobs = [job({ command: "post", target: draft.path })];
    expect(partStep(draft, bundle([draft]), jobs, false, [])).toEqual({
      kind: "post",
      text: "Posting now.",
      detail: "",
    });
  });

  it("keeps a draft ready to post while a post names only another part", () => {
    const one = part({ part: 1 });
    const two = part({ part: 2, issue: 5 });
    const jobs = [job({ command: "post", target: one.path, opts: { parts: "2" } })];
    expect(partStep(one, bundle([one, two]), jobs, false, [])?.text).toBe(
      "The draft is ready to post as an issue.",
    );
  });
  const ready = { ...run, state: "PR_READY", reasons: ["every check passed"], cost: 2.39 };

  it("leads an open PR with reviewing and merging it", () => {
    const p = part({ issue: 5, run: ready, pr: pr("OPEN") });
    expect(partStep(p, bundle([p]), [], false, [])).toEqual({
      kind: "pr",
      text: "PR #9 is ready: review it and merge it on GitHub.",
      detail: "every check passed · $2.39",
    });
  });

  it("asks for a rebuild after a closed PR or a run with no PR", () => {
    const closed = part({ issue: 5, run, pr: pr("CLOSED") });
    expect(partStep(closed, bundle([closed]), [], false, [])?.text).toBe(
      "PR #9 was closed without merging. Build it again to try again.",
    );
    const noPr = part({ issue: 5, run });
    expect(partStep(noPr, bundle([noPr]), [], false, [])).toMatchObject({
      kind: "build",
      text: "The run ended ESCALATE with no PR. Build it again to try again.",
    });
  });

  it("builds a posted part, or says what it waits on", () => {
    const p = part({ issue: 5 });
    expect(partStep(p, bundle([p]), [], false, [])?.kind).toBe("build");
    expect(partStep(p, bundle([p]), [], false, ["part 1 (#4)"])).toMatchObject({
      kind: "wait",
      text: "Build #5 once part 1 (#4) is merged.",
    });
  });

  it("posts a draft, and has nothing to do while busy or merged", () => {
    const draft = part({});
    expect(partStep(draft, bundle([draft]), [], false, [])?.kind).toBe("post");
    expect(partStep(draft, bundle([draft]), [], true, [])?.kind).toBe("none");
    const merged = part({ issue: 5, run: ready, pr: pr("MERGED") });
    expect(partStep(merged, bundle([merged]), [], false, [])?.text).toBe("Merged in PR #9.");
    const busy = part({ issue: 5 });
    const build = job({ command: "build", target: "5" });
    expect(partStep(busy, bundle([busy]), [build], false, [])?.text).toBe("Building now.");
  });

  it("has no step in an archived bundle", () => {
    const p = part({ issue: 5 });
    expect(partStep(p, bundle([p], { stage: "archived" }), [], false, [])).toBeNull();
  });
});

describe("partJobs", () => {
  it("returns the part's running or waiting jobs, not done ones or another part's", () => {
    const five = part({ part: 1, issue: 5 });
    const running = job({ id: "a", command: "build", target: "5" });
    const waiting = job({ id: "b", command: "build", target: "#5", state: "waiting" });
    const done = job({ id: "c", command: "build", target: "5", state: "done" });
    const other = job({ id: "d", command: "build", target: "6" });
    const draft = job({ id: "e", command: "draft", target: "t.md" });
    expect(partJobs(five, [running, waiting, done, other, draft])).toEqual([running, waiting]);
  });
});

describe("bundleJobs", () => {
  it("returns the bundle's running or waiting jobs that name none of its parts", () => {
    const five = part({ part: 1, issue: 5 });
    const draft = job({ id: "a", command: "draft", target: "t.md" });
    const revise = job({ id: "b", command: "revise", target: "t.md", state: "waiting" });
    const done = job({ id: "c", command: "draft", target: "t.md", state: "done" });
    const build = job({ id: "d", command: "build", target: "5" });
    expect(bundleJobs([draft, revise, done, build], [five])).toEqual([draft, revise]);
  });
});

describe("buildAllPlan and canBuildAll", () => {
  /** @param {string} state */
  const pr = (state) => ({ number: 9, url: "u", createdAt: null, updatedAt: null, state });
  /** @param {number} issue */
  const entry = (issue) => ({ issue, approved: "2026-01-01T00:00:00Z", waiting: null });

  it("builds two posted parts, stacked or as separate PRs", () => {
    const parts = [part({ part: 1, issue: 5 }), part({ part: 2, issue: 6 })];
    expect(buildAllPlan(parts, [], [], true)).toEqual([{ issue: 5 }, { issue: 6, stackOn: 5 }]);
    expect(buildAllPlan(parts, [], [], false)).toEqual([{ issue: 5 }, { issue: 6 }]);
    expect(canBuildAll(parts, [], [])).toBe(true);
  });

  it("skips a merged first part, so the second stacks on nothing", () => {
    const parts = [
      part({ part: 1, issue: 5, pr: pr("MERGED") }),
      part({ part: 2, issue: 6 }),
      part({ part: 3, issue: 7 }),
    ];
    expect(buildAllPlan(parts, [], [], true)).toEqual([{ issue: 6 }, { issue: 7, stackOn: 6 }]);
  });

  it("does not rebuild a part with an open PR, but stacks the next on it", () => {
    const parts = [
      part({ part: 1, issue: 5, run, pr: pr("OPEN") }),
      part({ part: 2, issue: 6 }),
      part({ part: 3, issue: 7, run }),
    ];
    expect(buildAllPlan(parts, [], [], true)).toEqual([
      { issue: 6, stackOn: 5 },
      { issue: 7, stackOn: 6 },
    ]);
  });

  it("leaves out a queued part and one building now, which stay links in the stack", () => {
    const parts = [
      part({ part: 1, issue: 5 }),
      part({ part: 2, issue: 6 }),
      part({ part: 3, issue: 7 }),
      part({ part: 4, issue: 8 }),
    ];
    const jobs = [job({ command: "build", target: "6" })];
    expect(buildAllPlan(parts, jobs, [entry(5)], true)).toEqual([
      { issue: 7, stackOn: 6 },
      { issue: 8, stackOn: 7 },
    ]);
  });

  it("is false for a bundle of three parts with only one buildable", () => {
    const parts = [
      part({ part: 1, issue: 5, pr: pr("MERGED") }),
      part({ part: 2, issue: 6, run, pr: pr("OPEN") }),
      part({ part: 3, issue: 7 }),
    ];
    expect(buildAllPlan(parts, [], [], true)).toEqual([{ issue: 7, stackOn: 6 }]);
    expect(canBuildAll(parts, [], [])).toBe(false);
  });
});
