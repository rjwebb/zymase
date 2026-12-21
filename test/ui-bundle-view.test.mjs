// @ts-check
import { describe, expect, it } from "vitest";
import {
  bundleJobs,
  bundleStatus,
  bundleSummary,
  isPosting,
  partJobs,
  partNext,
  partStatus,
  partStep,
  partWaitsOn,
  shortId,
  stageCounts,
} from "../ui/src/bundle-view.mjs";

/** @param {Partial<import("../ui/src/work.mjs").Part>} p */
const part = (p) =>
  /** @type {import("../ui/src/work.mjs").Part} */ ({
    file: "x.md",
    path: ".factory/packets/x.md",
    title: "a packet",
    issue: null,
    issueUrl: null,
    issueCreatedAt: null,
    issueUpdatedAt: null,
    lint: null,
    run: null,
    pr: null,
    images: 0,
    modifiedAt: null,
    blockedBy: [],
    blockedByDrafts: [],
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
  it("names the open issues and the unposted drafts it is blocked by", () => {
    const p = part({ issue: 165, blockedBy: [164, 90, 12] });
    expect(partWaitsOn(p, new Set([164, 165, 90]))).toEqual(["#164", "#90"]);
    const draft = part({ blockedByDrafts: ["x-1"] });
    expect(partWaitsOn(draft, new Set(), [{ key: "x-1", title: "Faster builds" }])).toEqual([
      "draft Faster builds",
    ]);
    const both = part({ issue: 165, blockedBy: [164] });
    expect(partWaitsOn(both, new Set([164]), [{ key: "x-1", title: "T" }])).toEqual([
      "#164",
      "draft T",
    ]);
  });

  it("drops a closed issue, and a draft not given (posted, or not here)", () => {
    const p = part({ blockedBy: [164], blockedByDrafts: ["x-1"] });
    expect(partWaitsOn(p, new Set())).toEqual([]);
  });
});

describe("partNext", () => {
  it("posts a draft, builds a posted packet and opens an open PR", () => {
    const posted = part({ issue: 5 });
    const b = bundle([posted]);
    expect(partNext(part({}), bundle([part({})]), [], false)).toBe("post");
    expect(partNext(posted, b, [], false)).toBe("build");
    expect(partNext(part({ issue: 5, run }), b, [], false)).toBe("build");
    const pr = { number: 9, url: "u", state: "OPEN", createdAt: null, updatedAt: null };
    expect(partNext(part({ issue: 5, run, pr }), b, [], false)).toBe("pr");
  });

  it("has none while building or drafting, or archived", () => {
    const posted = part({ issue: 5 });
    const b = bundle([posted]);
    expect(partNext(posted, b, [job({ command: "build", target: "5" })], false)).toBeNull();
    expect(partNext(part({}), bundle([part({})]), [], true)).toBeNull();
    expect(partNext(posted, bundle([posted], { stage: "archived" }), [], false)).toBeNull();
  });
});

describe("bundleSummary", () => {
  it("lists the issue and says the next step", () => {
    const p = part({ issue: 164 });
    expect(bundleSummary(bundle([p]), [], [], new Set([164]))).toEqual([
      "#164",
      "next: Build #164",
    ]);
    expect(bundleSummary(bundle([part({ issue: 164, run })]), [], [], new Set([164]))).toEqual([
      "#164",
      "next: Build #164 again",
    ]);
  });

  it("posts a draft even while it waits on an unposted draft", () => {
    const draft = part({ blockedByDrafts: ["x-1"] });
    const drafts = [{ key: "x-1", title: "T" }];
    expect(bundleSummary(bundle([draft]), [], [], new Set(), drafts)).toEqual([
      "next: Post the draft",
    ]);
  });

  it("has no next step while a posted packet waits on an issue or a draft", () => {
    const waits = part({ issue: 165, blockedBy: [164] });
    expect(bundleSummary(bundle([waits]), [], [], new Set([164, 165]))).toEqual(["#165"]);
    const onDraft = part({ issue: 165, blockedByDrafts: ["x-1"] });
    const drafts = [{ key: "x-1", title: "T" }];
    expect(bundleSummary(bundle([onDraft]), [], [], new Set([165]), drafts)).toEqual(["#165"]);
  });

  it("says an idea's and a waiting job's next step, and none when archived", () => {
    expect(bundleSummary(bundle([]), [], [], new Set())).toEqual([
      "not drafted yet",
      "next: Draft",
    ]);
    const waiting = job({ command: "draft", state: "waiting" });
    expect(bundleSummary(bundle([]), [waiting], [waiting], new Set())).toEqual([
      "next: answer its questions",
    ]);
    expect(
      bundleSummary(bundle([part({ issue: 5 })], { stage: "archived" }), [], [], new Set()),
    ).toEqual(["#5"]);
  });
});

describe("bundleStatus", () => {
  it("is the packet's status", () => {
    const posted = part({ issue: 5 });
    const build = job({ command: "build", target: "5" });
    expect(bundleStatus(bundle([posted]), [], [build])).toBe("building");
    expect(bundleStatus(bundle([posted]), [], [])).toBe("posted");
    const pr = { number: 9, url: "u", state: "OPEN", createdAt: null, updatedAt: null };
    expect(bundleStatus(bundle([part({ issue: 5, run, pr })]), [], [])).toBe("PR open");
  });

  it("is idea or drafting with no packet, and archived when archived", () => {
    expect(bundleStatus(bundle([]), [], [])).toBe("idea");
    const drafting = job({ command: "draft" });
    expect(bundleStatus(bundle([]), [drafting], [drafting])).toBe("drafting");
    expect(bundleStatus(bundle([part({ issue: 5 })], { stage: "archived" }), [], [])).toBe(
      "archived",
    );
  });
});

describe("stageCounts", () => {
  it("counts the packet at its stage, a merged one at Merged", () => {
    const merged = part({
      issue: 3,
      pr: { number: 9, url: "u", state: "MERGED", createdAt: null, updatedAt: null },
    });
    const at = (/** @type {import("../ui/src/work.mjs").Part} */ p) =>
      Object.fromEntries(stageCounts(bundle([p]), [], []).map((s) => [s.stage, s.count]));
    expect(at(part({ issue: 5 }))).toEqual({
      ideas: 0,
      drafting: 0,
      toBuild: 1,
      building: 0,
      toMerge: 0,
      merged: 0,
    });
    expect(at(merged)).toMatchObject({ toBuild: 0, merged: 1 });
    expect(
      stageCounts(bundle([merged]), [], [])
        .map((s) => s.title)
        .at(-1),
    ).toBe("Merged");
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

describe("isPosting", () => {
  const draft = part({});
  /** @param {object} j */
  const post = (j) => job({ command: "post", target: draft.path, ...j });

  it("is true while a post of the packet runs or waits", () => {
    expect(isPosting(draft, [post({})])).toBe(true);
    expect(isPosting(draft, [post({ state: "waiting" })])).toBe(true);
  });

  it("is false for a done post, other jobs and another packet's post", () => {
    expect(isPosting(draft, [post({ state: "done" })])).toBe(false);
    expect(isPosting(draft, [post({ command: "check" }), post({ command: "build" })])).toBe(false);
    expect(isPosting(draft, [post({ target: ".factory/packets/y.md" })])).toBe(false);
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

  it("keeps a draft ready to post while another draft is posted", () => {
    const draft = part({});
    const jobs = [job({ command: "post", target: ".factory/packets/y.md" })];
    expect(partStep(draft, bundle([draft]), jobs, false, [])?.text).toBe(
      "The draft is ready to post as an issue.",
    );
  });

  it("offers to post a draft that waits on an unposted draft", () => {
    const draft = part({ blockedByDrafts: ["y"] });
    expect(partStep(draft, bundle([draft]), [], false, ["draft Y"])?.kind).toBe("post");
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
    expect(partStep(p, bundle([p]), [], false, ["#4"])).toMatchObject({
      kind: "wait",
      text: "Build #5 once #4 is merged.",
    });
    expect(partStep(p, bundle([p]), [], false, ["#4", "draft Y"])).toMatchObject({
      kind: "wait",
      text: "Build #5 once #4 and draft Y are merged.",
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
  it("returns the packet's running or waiting jobs, not done ones or another packet's", () => {
    const five = part({ issue: 5 });
    const running = job({ id: "a", command: "build", target: "5" });
    const waiting = job({ id: "b", command: "build", target: "#5", state: "waiting" });
    const done = job({ id: "c", command: "build", target: "5", state: "done" });
    const other = job({ id: "d", command: "build", target: "6" });
    const draft = job({ id: "e", command: "draft", target: "t.md" });
    expect(partJobs(five, [running, waiting, done, other, draft])).toEqual([running, waiting]);
  });
});

describe("bundleJobs", () => {
  it("returns the bundle's running or waiting jobs that do not name its packet", () => {
    const five = part({ issue: 5 });
    const draft = job({ id: "a", command: "draft", target: "t.md" });
    const revise = job({ id: "b", command: "revise", target: "t.md", state: "waiting" });
    const done = job({ id: "c", command: "draft", target: "t.md", state: "done" });
    const build = job({ id: "d", command: "build", target: "5" });
    expect(bundleJobs([draft, revise, done, build], [five])).toEqual([draft, revise]);
  });
});
