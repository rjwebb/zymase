// @ts-check
/**
 * `zymase ui`'s build queue: builds a user has approved, which the server
 * starts itself once nothing blocks them and nothing conflicts with them.
 *
 * An approval (POST /api/queue in lib/ui-server.mjs) is kept in the local
 * bundle record of the issue's bundle, as an entry of its `queue`
 * (`queueBuild()` in lib/bundle.mjs), so it survives a restart of the server.
 * The queue runs only while `zymase ui` runs: nothing starts a queued build
 * while the server is stopped, and there is no background service.
 *
 * The server calls `run()` after an approval, when a build job ends, when the
 * GitHub copy changes (lib/ui-github.mjs) and once at start. Each run takes
 * every bundle's queue, oldest approval first, and `queueStep()` sorts the
 * entries:
 *
 *   - an entry whose issue is no longer open is dropped from the queue;
 *   - an entry waits while a build of its issue is running or waiting
 *     (`a build of #n is running`);
 *   - it waits while the Blocked by of its local draft names an open issue
 *     (`blocked by #n`). For an entry stacked on an open issue `p` (its
 *     opts carry `stackOn: p`, as `zymase build --stack-on p`), `p` does
 *     not count; its other open blockers do;
 *   - an entry stacked on an open issue `p` waits while `p` has no open PR
 *     from a `factory/<p>-...` branch (`waiting for #p's PR`), a queued or
 *     running build of `p` included: started before that PR is open, the
 *     build would end NO_OP. An entry stacked on a closed issue is checked
 *     as an unstacked one;
 *   - it waits while there is no local draft of its issue (`no draft of #n
 *     here`): its Scope is unknown, so it would risk a conflict;
 *   - it waits while its Scope overlaps (`scopesOverlap()` in
 *     lib/factory.mjs) the Scope of a build job that is running or waiting
 *     (`conflicts with the build of #k`), of an open factory PR, whose issue
 *     comes from its branch, `factory/<issue>-...` (`conflicts with PR #m`),
 *     or of an entry started earlier in the same pass (`conflicts with #k,
 *     started first`). A running build or open PR whose issue has no local
 *     draft overlaps every entry. Every shared path counts, `CHANGELOG.md`
 *     included. A stacked entry skips the open PRs of the stack below it:
 *     `p`'s PR, then the open PR whose head is that PR's base branch
 *     (`baseRefName`) when it is a factory branch, and so on down to main;
 *     every other build, PR and entry started first still counts;
 *   - while the GitHub copy cannot be read, every entry waits with gh's
 *     error, and none is dropped;
 *   - every other entry starts, in the same pass: there is no limit on builds
 *     running at once beyond these checks, so entries whose Scopes do not
 *     overlap build side by side.
 *
 * A started entry runs as a `build` job, as POST /api/jobs would start it,
 * with the options it was approved with, and leaves the queue. An entry
 * whose job clashes with one already running (`clashKey()` in
 * lib/ui-jobs.mjs) stays queued.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { listBundles, queueOf, unqueueBuild } from "./bundle.mjs";
import { blockers, pathIn, scopePaths, scopesOverlap } from "./factory.mjs";
import { readDraft } from "./packet.mjs";

/**
 * A queued build with the bundle whose record holds it.
 * @typedef {import("./bundle.mjs").QueuedBuild & { bundle: string }} QueueEntry
 */

/**
 * What the queue knows of a local draft: its issue, Scope and Blocked by, as
 * GET /api/packets gives them.
 * @typedef {{ issue: number | null, scope: string[], blockedBy: number[] }} QueueDraft
 */

/**
 * Sorts the queue: the entries to start now, the ones to drop (their issue
 * is closed), and each other entry with why it waits. Pure; the module
 * comment lists the checks, in the order they are made.
 * @template {{ issue: number, approved: string, opts?: { stackOn?: number } }} E
 * @param {{
 *   queue: E[],
 *   jobs: { command: string, target: string, state: string }[],
 *   issues: { number: number }[],
 *   prs: { number: number, state: string, headRefName: string, baseRefName?: string }[],
 *   drafts: QueueDraft[],
 *   githubError?: string,
 * }} input
 * @returns {{ start: E[], drop: E[], wait: (E & { waiting: string })[] }}
 */
export function queueStep({ queue, jobs, issues, prs, drafts, githubError }) {
  const ordered = [...queue].sort((a, b) => a.approved.localeCompare(b.approved));
  if (githubError)
    return { start: [], drop: [], wait: ordered.map((e) => ({ ...e, waiting: githubError })) };
  const open = new Set(issues.map((i) => i.number));
  /** @type {Map<number, QueueDraft>} */
  const draftOf = new Map();
  for (const d of drafts) if (d.issue != null && !draftOf.has(d.issue)) draftOf.set(d.issue, d);
  /** The Scope of issue `n`'s local draft, or null when it has none. */
  const scopeOf = (/** @type {number | null} */ n) =>
    n == null ? null : (draftOf.get(n)?.scope ?? null);

  const building = jobs
    .filter((j) => j.command === "build" && j.state !== "done")
    .map((j) => Number(j.target));
  const openPrs = prs.filter((pr) => pr.state === "OPEN");
  /** The issue a factory branch `factory/<issue>-...` builds, or null. */
  const issueOfBranch = (/** @type {string | undefined} */ branch) => {
    const m = /^factory\/(\d+)(?:-|$)/.exec(branch ?? "");
    return m ? Number(m[1]) : null;
  };
  /**
   * The open PRs of the stack under issue `p`: `p`'s own, then the PR whose
   * head is that one's base when it is a factory branch, and so on down to main.
   */
  const stackBelow = (/** @type {number} */ p) => {
    const below = new Set(openPrs.filter((pr) => issueOfBranch(pr.headRefName) === p));
    for (const pr of below) {
      if (issueOfBranch(pr.baseRefName) === null) continue;
      for (const next of openPrs) if (next.headRefName === pr.baseRefName) below.add(next);
    }
    return below;
  };
  /** @type {{ scope: string[] | null, reason: string, pr?: object }[]} */
  const busy = [
    ...building.map((k) => ({ scope: scopeOf(k), reason: `conflicts with the build of #${k}` })),
    ...openPrs.map((pr) => ({
      scope: scopeOf(issueOfBranch(pr.headRefName)),
      reason: `conflicts with PR #${pr.number}`,
      pr,
    })),
  ];

  /** @type {E[]} */
  const start = [];
  /** @type {E[]} */
  const drop = [];
  /** @type {(E & { waiting: string })[]} */
  const wait = [];
  for (const e of ordered) {
    const why = (() => {
      if (building.includes(e.issue)) return `a build of #${e.issue} is running`;
      // A stack on an open issue's PR; a closed parent leaves the entry unstacked.
      const stackOn = Number(e.opts?.stackOn);
      const parent = stackOn > 0 && open.has(stackOn) ? stackOn : null;
      const d = draftOf.get(e.issue);
      const blocker = d?.blockedBy.find((n) => n !== parent && open.has(n));
      if (blocker !== undefined) return `blocked by #${blocker}`;
      const below = parent === null ? new Set() : stackBelow(parent);
      if (parent !== null && !below.size) return `waiting for #${parent}'s PR`;
      if (!d) return `no draft of #${e.issue} here`;
      const hit = busy.find(
        (b) => !(b.pr && below.has(b.pr)) && (b.scope === null || scopesOverlap(d.scope, b.scope)),
      );
      if (hit) return hit.reason;
      const first = start.find((s) => scopesOverlap(d.scope, scopeOf(s.issue) ?? []));
      if (first) return `conflicts with #${first.issue}, started first`;
      return null;
    })();
    if (!open.has(e.issue)) drop.push(e);
    else if (why) wait.push({ ...e, waiting: why });
    else start.push(e);
  }
  return { start, drop, wait };
}

/**
 * Every bundle's queued builds, each with its bundle's ID, oldest approval first.
 * @param {string} repoRoot
 * @returns {QueueEntry[]}
 */
export function queuedBuilds(repoRoot) {
  return listBundles(repoRoot)
    .flatMap((bundle) => queueOf(bundle).map((e) => ({ ...e, bundle: bundle.id })))
    .sort((a, b) => a.approved.localeCompare(b.approved));
}

/**
 * The local drafts in .factory/packets/ (not their .body.md files), each with
 * its issue, Scope and Blocked by, as GET /api/packets reads them.
 * @param {string} repoRoot
 * @param {string} repo the repository as `owner/name`, for Blocked by's issue URLs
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
 * The queue over `repoRoot`'s bundle records, starting builds as `jobs` and
 * reading the open issues and factory PRs from `github`. `onStart` is called
 * with each job it starts. `repo` is the repository as `owner/name`.
 * @param {{
 *   repoRoot: string,
 *   repo?: string,
 *   jobs: ReturnType<typeof import("./ui-jobs.mjs").createJobs>,
 *   github: ReturnType<typeof import("./ui-github.mjs").createGithubCache>,
 *   onStart?: (job: import("./ui-jobs.mjs").Job) => void,
 * }} options
 */
export function createQueue({ repoRoot, repo = path.basename(repoRoot), jobs, github, onStart }) {
  let running = false;
  let again = false;

  /**
   * The queue sorted by `queueStep()`, or null when nothing is queued (and
   * then GitHub is not asked).
   */
  function step() {
    const queue = queuedBuilds(repoRoot);
    if (!queue.length) return null;
    const { issues, issuesError } = github.issues();
    const { prs, prsError } = github.prs();
    return queueStep({
      queue,
      jobs: jobs.list(),
      issues,
      prs,
      drafts: queueDrafts(repoRoot, repo),
      githubError: issuesError ?? prsError,
    });
  }

  function pass() {
    const sorted = step();
    if (!sorted) return;
    for (const e of sorted.drop) unqueueBuild(repoRoot, e.bundle, e.issue);
    for (const e of sorted.start) {
      const started = jobs.start({
        command: "build",
        target: String(e.issue),
        comment: "",
        opts: e.opts,
      });
      if ("clash" in started) continue;
      unqueueBuild(repoRoot, e.bundle, e.issue);
      onStart?.(started.job);
    }
  }

  return {
    /**
     * Starts every queued build that can start now, and drops the entries of
     * closed issues. A call made while one runs (a GitHub change it causes,
     * say) makes that one go round again rather than overlap it.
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
          pass();
        } while (again);
      } finally {
        running = false;
      }
    },
    /**
     * Every queued build, oldest approval first, with `waiting`: why it waits,
     * or null when it would start now.
     * @returns {(QueueEntry & { waiting: string | null })[]}
     */
    list() {
      const sorted = step();
      if (!sorted) return [];
      const why = new Map(sorted.wait.map((e) => [`${e.bundle} ${e.issue}`, e.waiting]));
      for (const e of sorted.drop) why.set(`${e.bundle} ${e.issue}`, `#${e.issue} is not open`);
      return [...sorted.start, ...sorted.drop, ...sorted.wait]
        .map(({ issue, bundle, approved, opts }) => ({
          issue,
          bundle,
          approved,
          opts,
          waiting: why.get(`${bundle} ${issue}`) ?? null,
        }))
        .sort((a, b) => a.approved.localeCompare(b.approved));
    },
  };
}
