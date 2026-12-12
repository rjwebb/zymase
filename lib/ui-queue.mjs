// @ts-check
/**
 * The build queue of `zymase ui`: builds approved (POST /api/queue in
 * lib/ui-server.mjs) and started by zymase itself once nothing blocks or
 * conflicts with them.
 *
 * An approval is an entry `{ issue, approved, opts }` in the `queue` of the
 * bundle record that holds the issue (lib/bundle.mjs), so it is local, and
 * outlives a restart of the server. The queue runs only while `zymase ui`
 * runs: nothing starts a queued build while the server is stopped, and the
 * server runs the queue once when it starts.
 *
 * Each run (`createQueue().run()`) takes the entries oldest approval first
 * and, with `queueStep()`:
 *
 * - drops an entry whose issue is no longer open;
 * - skips an entry while a build of its issue is running or waiting (`a
 *   build of #n is running`);
 * - makes an entry with no local draft in .factory/packets/ wait (`no draft
 *   of #n here`): its Scope is unknown, so it waits rather than risk a
 *   conflict;
 * - makes an entry wait while its draft's Blocked by names an open issue
 *   (`blocked by #n`);
 * - makes an entry wait while its draft's Scope overlaps (`scopesOverlap()`
 *   in lib/factory.mjs) the Scope of a build job that is running or waiting
 *   (`conflicts with the build of #k`), of an open factory/ PR, its issue
 *   taken from its branch `factory/<issue>-...` (`conflicts with PR #m`), or
 *   of an entry started earlier in the same run (`conflicts with #k, started
 *   first`). A running build or open PR whose issue has no local draft
 *   overlaps every entry. Every shared path counts, `CHANGELOG.md` included.
 *
 * Every other entry starts in the same run, with no other limit on how many
 * builds run at once, so entries whose Scopes do not overlap build side by
 * side. A started entry leaves its bundle's queue; one whose build clashes
 * with a running job (lib/ui-jobs.mjs) stays for the next run. The server
 * runs the queue after an approval, when a build job ends, when its copy of
 * the GitHub issues and PRs changes, and once when it starts. A run does
 * nothing while that copy could not be fetched, so a failing gh drops no
 * entry.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { listBundles, queueOf, unqueueBuild } from "./bundle.mjs";
import { blockers, pathIn, scopePaths, scopesOverlap } from "./factory.mjs";
import { readDraft } from "./packet.mjs";

/**
 * @typedef {import("./bundle.mjs").QueuedBuild} QueuedBuild
 * @typedef {{ issue: number | null, scope: string[], blockedBy: number[] }} QueueDraft
 *   a local draft, as GET /api/packets gives it
 */

/** The issue of a factory/ branch, `factory/<issue>-...`, or null. */
const branchIssue = (/** @type {string} */ ref) => {
  const m = /^factory\/(\d+)-/.exec(ref);
  return m ? Number(m[1]) : null;
};

/**
 * One run of the queue, with no side effects: the entries to start now,
 * oldest approval first, the entries that wait, each with why, and the
 * entries to drop because their issue is no longer open.
 * @template {QueuedBuild} E
 * @param {{
 *   queue: E[],
 *   jobs: { command: string, target: string, state: string }[],
 *   issues: { number: number }[],
 *   prs: { number: number, headRefName: string, state: string }[],
 *   drafts: QueueDraft[],
 * }} input
 * @returns {{ start: E[], waiting: { entry: E, reason: string }[], dropped: E[] }}
 */
export function queueStep({ queue, jobs, issues, prs, drafts }) {
  const open = new Set(issues.map((i) => i.number));
  /** @type {Map<number, QueueDraft>} */
  const draftOf = new Map();
  for (const d of drafts) if (d.issue !== null && !draftOf.has(d.issue)) draftOf.set(d.issue, d);
  /** The Scope of issue `n`'s draft, or null when it has none here. */
  const scopeOf = (/** @type {number} */ n) => draftOf.get(n)?.scope ?? null;

  const building = jobs
    .filter((j) => j.command === "build" && j.state !== "done")
    .map((j) => Number(j.target));
  const openPrs = prs
    .filter((p) => p.state === "OPEN")
    .map((p) => ({ number: p.number, issue: branchIssue(p.headRefName) }))
    .filter((p) => p.issue !== null);

  /** @type {E[]} */
  const start = [];
  /** @type {{ entry: E, reason: string }[]} */
  const waiting = [];
  /** @type {E[]} */
  const dropped = [];
  const sorted = [...queue].sort((a, b) => a.approved.localeCompare(b.approved));
  for (const entry of sorted) {
    const n = entry.issue;
    if (!open.has(n)) {
      dropped.push(entry);
      continue;
    }
    const wait = (/** @type {string} */ reason) => waiting.push({ entry, reason });
    if (building.includes(n)) {
      wait(`a build of #${n} is running`);
      continue;
    }
    const draft = draftOf.get(n);
    if (!draft) {
      wait(`no draft of #${n} here`);
      continue;
    }
    const blocker = draft.blockedBy.find((b) => open.has(b));
    if (blocker !== undefined) {
      wait(`blocked by #${blocker}`);
      continue;
    }
    /** Whether issue `k`'s Scope overlaps this entry's; an unknown Scope does. */
    const overlaps = (/** @type {number} */ k) => {
      const other = scopeOf(k);
      return other === null || scopesOverlap(draft.scope, other);
    };
    const job = building.find(overlaps);
    if (job !== undefined) {
      wait(`conflicts with the build of #${job}`);
      continue;
    }
    const openPr = openPrs.find((p) => overlaps(/** @type {number} */ (p.issue)));
    if (openPr) {
      wait(`conflicts with PR #${openPr.number}`);
      continue;
    }
    const earlier = start.find((e) => overlaps(e.issue));
    if (earlier) {
      wait(`conflicts with #${earlier.issue}, started first`);
      continue;
    }
    start.push(entry);
  }
  return { start, waiting, dropped };
}

/**
 * The local drafts in .factory/packets/ (not their .body.md files), each with
 * its issue, Scope and Blocked by, read as GET /api/packets reads them.
 * @param {string} repoRoot
 * @param {string} repo the repository's owner/name, for Blocked by's issue URLs
 * @returns {QueueDraft[]}
 */
export function queueDrafts(repoRoot, repo) {
  const dir = path.join(repoRoot, ".factory", "packets");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".md") && !f.endsWith(".body.md"))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .map((file) => {
      const draft = readDraft(readFileSync(path.join(dir, file), "utf8"));
      return {
        issue: draft.issue,
        scope: scopePaths(draft.packet.Scope ?? "", pathIn(repoRoot)),
        blockedBy: blockers(draft.packet["Blocked by"] ?? "", repo),
      };
    });
}

/**
 * The queue of `repoRoot`'s bundles over the job registry `jobs` and the
 * GitHub copy `github` (lib/ui-github.mjs). `repo` is the repository's
 * owner/name, for Blocked by's issue URLs; `onStart` is called with each
 * build job the queue starts.
 * @param {{
 *   repoRoot: string,
 *   repo?: string,
 *   jobs: Pick<ReturnType<typeof import("./ui-jobs.mjs").createJobs>, "list" | "start">,
 *   github: { issues(): { issues: { number: number }[], issuesError?: string }, prs(): { prs: { number: number, headRefName: string, state: string }[], prsError?: string } },
 *   onStart?: (job: import("./ui-jobs.mjs").Job) => void,
 * }} options
 */
export function createQueue({
  repoRoot,
  repo = path.basename(repoRoot),
  jobs,
  github,
  onStart = () => {},
}) {
  /** Every queued entry, with the ID of the bundle that holds it. */
  const entries = () =>
    listBundles(repoRoot).flatMap((bundle) =>
      queueOf(bundle).map((e) => ({ ...e, bundle: bundle.id })),
    );

  /**
   * One step over the queue as it stands, or why it cannot be judged now.
   * @param {ReturnType<typeof entries>} queue
   */
  const step = (queue) => {
    const issues = github.issues();
    const prs = github.prs();
    const error = issues.issuesError ?? prs.prsError;
    if (error !== undefined) return { error };
    return queueStep({
      queue,
      jobs: jobs.list(),
      issues: issues.issues,
      prs: prs.prs,
      drafts: queueDrafts(repoRoot, repo),
    });
  };

  let running = false;
  let again = false;

  return {
    /**
     * Starts each entry that can start now, and drops each whose issue is no
     * longer open. A call made while a run is going on (a GitHub copy's
     * change it caused, say) runs again once it ends, so runs never overlap.
     */
    run() {
      if (running) {
        again = true;
        return;
      }
      running = true;
      try {
        do {
          again = false;
          const queue = entries();
          // With nothing queued, GitHub's copy is not even read.
          if (!queue.length) break;
          const result = step(queue);
          if ("error" in result) break;
          for (const entry of result.dropped) unqueueBuild(repoRoot, entry.bundle, entry.issue);
          for (const entry of result.start) {
            const started = jobs.start({
              command: "build",
              target: String(entry.issue),
              comment: "",
              opts: entry.opts,
            });
            if ("clash" in started) continue;
            unqueueBuild(repoRoot, entry.bundle, entry.issue);
            onStart(started.job);
          }
        } while (again);
      } finally {
        running = false;
        again = false;
      }
    },
    /**
     * Every queued entry, oldest approval first, with its bundle's ID and
     * `waiting`: why it waits, or null when it would start now. An entry
     * whose issue is no longer open is left out, as the next run drops it.
     * While the GitHub copy cannot be fetched, every entry waits with why.
     * @returns {(QueuedBuild & { bundle: string, waiting: string | null })[]}
     */
    status() {
      const queue = entries();
      if (!queue.length) return [];
      const result = step(queue);
      if ("error" in result)
        return queue
          .sort((a, b) => a.approved.localeCompare(b.approved))
          .map((e) => ({ ...e, waiting: result.error }));
      const why = new Map(result.waiting.map((w) => [w.entry, w.reason]));
      const dropped = new Set(result.dropped);
      return queue
        .filter((e) => !dropped.has(e))
        .sort((a, b) => a.approved.localeCompare(b.approved))
        .map((e) => ({ ...e, waiting: why.get(e) ?? null }));
    },
  };
}
