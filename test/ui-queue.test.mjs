// @ts-check
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createBundle, listBundles, queueBuild, queueOf } from "../lib/bundle.mjs";
import { renderDraft } from "../lib/packet.mjs";
import { createJobs } from "../lib/ui-jobs.mjs";
import { createQueue, queueStep } from "../lib/ui-queue.mjs";

/**
 * A queue entry for `issue`, approved at minute `minute`.
 * @param {number} issue
 * @param {number} [minute]
 */
const entry = (issue, minute = 0) => ({
  issue,
  approved: new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString(),
  opts: {},
});

/** Open issues with these numbers, as the GitHub copy lists them. */
const open = (/** @type {number[]} */ ...numbers) => numbers.map((number) => ({ number }));

/**
 * A local draft of `issue` with this Scope and Blocked by.
 * @param {number} issue
 * @param {string[]} scope
 * @param {number[]} [blockedBy]
 */
const draft = (issue, scope, blockedBy = []) => ({ issue, scope, blockedBy });

/**
 * A factory PR of `issue`.
 * @param {number} number
 * @param {number} issue
 * @param {"OPEN" | "MERGED" | "CLOSED"} [state]
 */
const pr = (number, issue, state = "OPEN") => ({
  number,
  headRefName: `factory/${issue}-abc-x`,
  state,
});

/** A build job of `issue` in `state`. */
const build = (/** @type {number} */ issue, state = "running") => ({
  command: "build",
  target: String(issue),
  state,
});

/** The issues `queueStep` starts, and the reason each other entry waits. */
function summary(/** @type {ReturnType<typeof queueStep>} */ step) {
  return {
    start: step.start.map((e) => e.issue),
    waiting: Object.fromEntries(step.waiting.map((w) => [w.entry.issue, w.reason])),
    dropped: step.dropped.map((e) => e.issue),
  };
}

describe("queueStep", () => {
  it("makes an entry wait while an open PR's Scope overlaps its own, and starts it once the PR is merged", () => {
    const base = {
      queue: [entry(5)],
      jobs: [],
      issues: open(5, 7),
      drafts: [draft(5, ["lib/a.mjs"]), draft(7, ["lib/"])],
    };
    expect(summary(queueStep({ ...base, prs: [pr(40, 7)] }))).toEqual({
      start: [],
      waiting: { 5: "conflicts with PR #40" },
      dropped: [],
    });
    expect(summary(queueStep({ ...base, prs: [pr(40, 7, "MERGED")] }))).toEqual({
      start: [5],
      waiting: {},
      dropped: [],
    });
  });

  it("drops an entry whose issue is no longer open", () => {
    const step = queueStep({
      queue: [entry(5)],
      jobs: [],
      issues: open(),
      prs: [],
      drafts: [draft(5, ["lib/a.mjs"])],
    });
    expect(summary(step)).toEqual({ start: [], waiting: {}, dropped: [5] });
  });

  it("skips an entry while a build of its issue is running or waiting", () => {
    for (const state of ["running", "waiting"]) {
      const step = queueStep({
        queue: [entry(5)],
        jobs: [build(5, state)],
        issues: open(5),
        prs: [],
        drafts: [draft(5, ["lib/a.mjs"])],
      });
      expect(summary(step).start).toEqual([]);
      expect(summary(step).waiting).toEqual({ 5: "a build of #5 is running" });
    }
  });

  it("makes an entry wait while its Blocked by names an open issue", () => {
    const base = { queue: [entry(5)], jobs: [], prs: [], drafts: [draft(5, ["lib/a.mjs"], [3])] };
    expect(summary(queueStep({ ...base, issues: open(3, 5) })).waiting).toEqual({
      5: "blocked by #3",
    });
    expect(summary(queueStep({ ...base, issues: open(5) })).start).toEqual([5]);
  });

  it("makes an entry with no local draft wait", () => {
    const step = queueStep({ queue: [entry(5)], jobs: [], issues: open(5), prs: [], drafts: [] });
    expect(summary(step).waiting).toEqual({ 5: "no draft of #5 here" });
  });

  it("makes an entry wait while a running build's Scope overlaps its own", () => {
    const base = {
      queue: [entry(5)],
      issues: open(5, 6),
      prs: [],
      drafts: [draft(5, ["lib/a.mjs"]), draft(6, ["lib/*.mjs"])],
    };
    expect(summary(queueStep({ ...base, jobs: [build(6)] })).waiting).toEqual({
      5: "conflicts with the build of #6",
    });
    expect(summary(queueStep({ ...base, jobs: [build(6, "done")] })).start).toEqual([5]);
  });

  it("counts a running build or open PR whose issue has no local draft as overlapping every entry", () => {
    const base = { queue: [entry(5)], issues: open(5), drafts: [draft(5, ["lib/a.mjs"])] };
    expect(summary(queueStep({ ...base, jobs: [build(8)], prs: [] })).waiting).toEqual({
      5: "conflicts with the build of #8",
    });
    expect(summary(queueStep({ ...base, jobs: [], prs: [pr(41, 9)] })).waiting).toEqual({
      5: "conflicts with PR #41",
    });
  });

  it("starts two entries with disjoint Scopes in one pass", () => {
    const step = queueStep({
      queue: [entry(5), entry(6, 1)],
      jobs: [],
      issues: open(5, 6),
      prs: [],
      drafts: [draft(5, ["lib/a.mjs"]), draft(6, ["lib/b.mjs"])],
    });
    expect(summary(step)).toEqual({ start: [5, 6], waiting: {}, dropped: [] });
  });

  it("starts only the older of two entries that both name CHANGELOG.md", () => {
    const step = queueStep({
      // The newer is listed first: entries are taken oldest approval first.
      queue: [entry(6, 1), entry(5)],
      jobs: [],
      issues: open(5, 6),
      prs: [],
      drafts: [draft(5, ["lib/a.mjs", "CHANGELOG.md"]), draft(6, ["lib/b.mjs", "CHANGELOG.md"])],
    });
    expect(summary(step)).toEqual({
      start: [5],
      waiting: { 6: "conflicts with #5, started first" },
      dropped: [],
    });
  });
});

describe("createQueue", () => {
  it("starts a ready entry's build and takes it off its bundle, leaving one that waits", () => {
    const root = mkdtempSync(path.join(tmpdir(), "zymase-ui-queue-"));
    const packets = path.join(root, ".factory", "packets");
    mkdirSync(packets, { recursive: true });
    writeFileSync(
      path.join(packets, "5.md"),
      renderDraft({ title: "A", issue: 5, sections: { Scope: "- `lib/a.mjs`\n- `CHANGELOG.md`" } }),
    );
    writeFileSync(
      path.join(packets, "6.md"),
      renderDraft({ title: "B", issue: 6, sections: { Scope: "- `lib/b.mjs`\n- `CHANGELOG.md`" } }),
    );
    const a = createBundle(root, { idea: { issue: 5 } });
    const b = createBundle(root, { idea: { issue: 6 } });
    queueBuild(root, a.id, entry(5));
    queueBuild(root, b.id, entry(6, 1));
    // Builds that never end, so the started one is still running.
    const jobs = createJobs({ runner: () => new Promise(() => {}) });
    const github = {
      issues: () => ({ issues: open(5, 6) }),
      prs: () => ({ prs: [] }),
    };
    const queue = createQueue({ repoRoot: root, jobs, github });
    queue.run();
    expect(jobs.list().map((j) => [j.command, j.target])).toEqual([["build", "5"]]);
    const left = listBundles(root).flatMap((bundle) => queueOf(bundle).map((e) => e.issue));
    expect(left).toEqual([6]);
    expect(queue.status().map((e) => [e.issue, e.waiting])).toEqual([
      [6, "conflicts with the build of #5"],
    ]);
  });
});
