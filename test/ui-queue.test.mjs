// @ts-check
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createBundle, queueBuild } from "../lib/bundle.mjs";
import { queuedBuilds, queueStep } from "../lib/ui-queue.mjs";

const BUNDLE = "11111111-2222-4333-8444-555555555555";

/**
 * A queue entry for issue `issue`, approved at minute `minute`.
 * @param {number} issue
 * @param {number} [minute]
 */
const entry = (issue, minute = 0) => ({
  issue,
  bundle: BUNDLE,
  approved: new Date(Date.UTC(2026, 11, 12, 10, minute)).toISOString(),
  opts: { budget: "5" },
});

/**
 * A local draft of `issue` with this Scope and Blocked by.
 * @param {number} issue
 * @param {string[]} scope
 * @param {number[]} [blockedBy]
 */
const draft = (issue, scope, blockedBy = []) => ({ issue, scope, blockedBy });

/** Open issues with these numbers, as the GitHub copy lists them. */
const open = (/** @type {number[]} */ ...numbers) =>
  numbers.map((number) => ({ number, title: `#${number}`, url: "", labels: [] }));

/** A factory PR on `factory/<issue>-abc-x`. */
const pr = (/** @type {number} */ number, /** @type {number} */ issue, state = "OPEN") => ({
  number,
  title: "",
  url: "",
  state,
  headRefName: `factory/${issue}-abc-x`,
});

/** A build job of `issue`. */
const build = (/** @type {number} */ issue, state = "running") => ({
  command: "build",
  target: String(issue),
  state,
});

const issuesOf = (/** @type {{ issue: number }[]} */ list) => list.map((e) => e.issue);

describe("queueStep", () => {
  it("holds an entry whose Scope overlaps an open PR's, and starts it once the PR is merged", () => {
    const base = {
      queue: [entry(9)],
      jobs: [],
      issues: open(7, 9),
      drafts: [draft(9, ["lib/a.mjs"]), draft(7, ["lib/"])],
    };
    const held = queueStep({ ...base, prs: [pr(30, 7)] });
    expect(held.start).toEqual([]);
    expect(held.wait).toEqual([{ ...entry(9), waiting: "conflicts with PR #30" }]);

    const merged = queueStep({ ...base, prs: [pr(30, 7, "MERGED")] });
    expect(issuesOf(merged.start)).toEqual([9]);
    expect(merged.wait).toEqual([]);
  });

  it("drops an entry whose issue is no longer open", () => {
    const step = queueStep({
      queue: [entry(9)],
      jobs: [],
      issues: open(1),
      prs: [],
      drafts: [draft(9, ["lib/a.mjs"])],
    });
    expect(issuesOf(step.drop)).toEqual([9]);
    expect(step.start).toEqual([]);
    expect(step.wait).toEqual([]);
  });

  it("skips an entry while a build of its issue is running or waiting", () => {
    for (const state of ["running", "waiting"]) {
      const step = queueStep({
        queue: [entry(9)],
        jobs: [build(9, state)],
        issues: open(9),
        prs: [],
        drafts: [draft(9, ["lib/a.mjs"])],
      });
      expect(step.start).toEqual([]);
      expect(step.wait).toEqual([{ ...entry(9), waiting: "a build of #9 is running" }]);
    }
  });

  it("does not count a build that has ended", () => {
    const step = queueStep({
      queue: [entry(9)],
      jobs: [build(9, "done"), build(4, "done")],
      issues: open(9),
      prs: [],
      drafts: [draft(9, ["lib/a.mjs"])],
    });
    expect(issuesOf(step.start)).toEqual([9]);
  });

  it("holds an entry while its Blocked by names an open issue", () => {
    const step = queueStep({
      queue: [entry(9)],
      jobs: [],
      issues: open(3, 9),
      prs: [],
      drafts: [draft(9, ["lib/a.mjs"], [2, 3])],
    });
    expect(step.wait).toEqual([{ ...entry(9), waiting: "blocked by #3" }]);
  });

  it("holds an entry with no local draft, as its Scope is unknown", () => {
    const step = queueStep({ queue: [entry(9)], jobs: [], issues: open(9), prs: [], drafts: [] });
    expect(step.wait).toEqual([{ ...entry(9), waiting: "no draft of #9 here" }]);
  });

  it("holds an entry whose Scope overlaps a running build's", () => {
    const step = queueStep({
      queue: [entry(9)],
      jobs: [build(4, "waiting")],
      issues: open(4, 9),
      prs: [],
      drafts: [draft(9, ["lib/a.mjs"]), draft(4, ["lib/a.mjs", "lib/b.mjs"])],
    });
    expect(step.wait).toEqual([{ ...entry(9), waiting: "conflicts with the build of #4" }]);
  });

  it("starts an entry beside a running build and an open PR whose Scopes it does not share", () => {
    const step = queueStep({
      queue: [entry(9)],
      jobs: [build(4)],
      issues: open(4, 7, 9),
      prs: [pr(30, 7), pr(31, 8, "CLOSED")],
      drafts: [draft(9, ["lib/a.mjs"]), draft(4, ["lib/b.mjs"]), draft(7, ["test/"])],
    });
    expect(issuesOf(step.start)).toEqual([9]);
  });

  it("counts a running build or open PR with no local draft as overlapping every entry", () => {
    const building = queueStep({
      queue: [entry(9)],
      jobs: [build(4)],
      issues: open(4, 9),
      prs: [],
      drafts: [draft(9, ["lib/a.mjs"])],
    });
    expect(building.wait).toEqual([{ ...entry(9), waiting: "conflicts with the build of #4" }]);
    const pulled = queueStep({
      queue: [entry(9)],
      jobs: [],
      issues: open(9),
      prs: [pr(30, 7)],
      drafts: [draft(9, ["lib/a.mjs"])],
    });
    expect(pulled.wait).toEqual([{ ...entry(9), waiting: "conflicts with PR #30" }]);
  });

  it("starts entries whose Scopes are disjoint side by side, in one pass", () => {
    const step = queueStep({
      queue: [entry(9, 1), entry(8, 2)],
      jobs: [],
      issues: open(8, 9),
      prs: [],
      drafts: [draft(9, ["lib/a.mjs"]), draft(8, ["lib/b.mjs"])],
    });
    expect(issuesOf(step.start)).toEqual([9, 8]);
    expect(step.wait).toEqual([]);
  });

  it("starts only the older of two entries that both name CHANGELOG.md", () => {
    const step = queueStep({
      queue: [entry(9, 5), entry(8, 2)],
      jobs: [],
      issues: open(8, 9),
      prs: [],
      drafts: [draft(9, ["lib/a.mjs", "CHANGELOG.md"]), draft(8, ["lib/b.mjs", "CHANGELOG.md"])],
    });
    expect(issuesOf(step.start)).toEqual([8]);
    expect(step.wait).toEqual([{ ...entry(9, 5), waiting: "conflicts with #8, started first" }]);
  });

  it("starts nothing and drops nothing while the GitHub copy cannot be read", () => {
    const step = queueStep({
      queue: [entry(9)],
      jobs: [],
      issues: [],
      prs: [],
      drafts: [draft(9, ["lib/a.mjs"])],
      githubError: "could not list the GitHub issues: offline",
    });
    expect(step.start).toEqual([]);
    expect(step.drop).toEqual([]);
    expect(step.wait).toEqual([
      { ...entry(9), waiting: "could not list the GitHub issues: offline" },
    ]);
  });
});

describe("queueStep for an entry saved with a stackOn", () => {
  /** An entry of `issue` saved, before stacking was removed, with `stackOn: parent`. */
  const saved = (/** @type {number} */ issue, /** @type {number} */ parent) => ({
    ...entry(issue),
    opts: { budget: "5", stackOn: parent },
  });

  it("waits while its Blocked by names the open parent, even with the parent's PR open", () => {
    const step = queueStep({
      queue: [saved(12, 11)],
      jobs: [],
      issues: open(11, 12),
      prs: [pr(30, 11)],
      drafts: [draft(12, ["lib/a.mjs"], [11]), draft(11, ["lib/b.mjs"])],
    });
    expect(step.start).toEqual([]);
    expect(step.wait).toEqual([{ ...saved(12, 11), waiting: "blocked by #11" }]);
  });

  it("starts once the parent is closed and its PR is no longer open", () => {
    const step = queueStep({
      queue: [saved(12, 11)],
      jobs: [],
      issues: open(12),
      prs: [pr(30, 11, "MERGED")],
      drafts: [draft(12, ["lib/a.mjs"], [11]), draft(11, ["lib/a.mjs"])],
    });
    expect(issuesOf(step.start)).toEqual([12]);
    expect(step.wait).toEqual([]);
  });

  it("is held by an open PR of its parent whose Scope overlaps", () => {
    const step = queueStep({
      queue: [saved(12, 11)],
      jobs: [],
      issues: open(12),
      prs: [pr(30, 11)],
      drafts: [draft(12, ["lib/a.mjs"]), draft(11, ["lib/a.mjs"])],
    });
    expect(step.start).toEqual([]);
    expect(step.wait).toEqual([{ ...saved(12, 11), waiting: "conflicts with PR #30" }]);
  });
});

describe("queuedBuilds", () => {
  it("gives an entry saved with a stackOn without it", () => {
    const root = mkdtempSync(path.join(tmpdir(), "zymase-queue-"));
    const bundle = createBundle(root);
    queueBuild(root, bundle.id, {
      issue: 12,
      approved: new Date().toISOString(),
      opts: { budget: "5", stackOn: 11 },
    });
    expect(queuedBuilds(root).map((e) => [e.issue, e.opts])).toEqual([[12, { budget: "5" }]]);
  });
});
