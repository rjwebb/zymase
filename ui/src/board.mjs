// @ts-check
/**
 * The Bundles board: columns for the stages (Ideas, Drafting, Ready to
 * Build, Building, Ready to Merge), a shared top row for the ideas and drafts not posted yet and the
 * bundles of one part, and a row (a swimlane) for each bundle of two or more
 * parts once any of them is posted, with a card per part not merged yet.
 * Merged bundles are left off; the Merged view lists them. Built from
 * the bundles (work.mjs), the job list (GET /api/jobs) and the open issues
 * (the keys of GET /api/ideas's `issueTimes`: the server's copy of the open
 * issues), and the build queue (GET /api/queue). Pure, so it is tested
 * without a DOM. There are no stage chips: a
 * card's column is its stage. There is no Ready to Review column: a draft not
 * posted yet sits in Ready to Build beside the posted parts, with Post as its
 * step until it has an issue, then Build.
 */
import { duration } from "./jobs.mjs";
import { byUpdated, findBundle } from "./work.mjs";

/** The board's columns, in order. */
export const COLUMNS = /** @type {const} */ ([
  "ideas",
  "drafting",
  "toBuild",
  "building",
  "toMerge",
]);

/** The column headings. */
export const COLUMN_TITLES = {
  ideas: "Ideas",
  drafting: "Drafting",
  toBuild: "Ready to Build",
  building: "Building",
  toMerge: "Ready to Merge",
};

/**
 * @typedef {(typeof COLUMNS)[number]} Column
 * @typedef {import("./work.mjs").Bundle} Bundle
 * @typedef {import("./work.mjs").Part} Part
 * @typedef {import("./jobs.mjs").Job & { ref?: string | null }} Job
 */

/**
 * A card: a bundle of no posted part or of one part (`part` is its one part,
 * or null), or one part of a bundle's row. `jobs` are its jobs, oldest first:
 * those whose target names its part (namesPart) and, on a top-row card, those
 * whose bundle is the card's; `waiting` whether one of them waits for answers;
 * `blockedBy` the open issues its part's Blocked by (`blockedBy` on GET
 * /api/packets) names; `queued` its part's approved build on the build queue
 * (GET /api/queue): when it was approved and why it waits (`waiting`, the
 * server's reason, such as "blocked by #9", or null when it starts at the
 * queue's next run), or null when its part is not queued.
 * @typedef {{ key: string, bundle: Bundle, part: Part | null, column: Column, jobs: Job[],
 *   waiting: boolean, blockedBy: number[], queued: Queued | null }} Card
 */

/**
 * An entry of the build queue (GET /api/queue in lib/ui-server.mjs): a build
 * approved and not started yet.
 * @typedef {{ issue: number, bundle?: string, approved: string, opts?: Record<string, unknown>,
 *   waiting: string | null }} QueueEntry
 * @typedef {{ approved: string, waiting: string | null }} Queued
 */

/**
 * A part's entry on the queue, as a card's `queued`, or null.
 * @param {Part | null} part
 * @param {QueueEntry[]} queue
 * @returns {Queued | null}
 */
const queuedFor = (part, queue) => {
  const entry = part?.issue != null ? queue.find((e) => e.issue === part.issue) : undefined;
  return entry ? { approved: entry.approved, waiting: entry.waiting ?? null } : null;
};

/**
 * A cell's cards.
 * @typedef {{ cards: Card[] }} Cell
 * @typedef {Record<Column, Cell>} Cells
 */

/**
 * A bundle's row: its parts' cards, the count of its parts and of those
 * merged, its cost (its parts' latest build runs'), whether any of its
 * jobs waits for answers, and `jobs`: its bundle's brainstorm, draft and revise jobs (namesBundle),
 * oldest first, which name the whole bundle and so are on none of its cards.
 * @typedef {{ key: string, bundle: Bundle, parts: number, merged: number, cost: number,
 *   waiting: boolean, jobs: Job[], cells: Cells }} Row
 */

/**
 * The issue number a job's target names (`12` or `#12`), or null.
 * @param {string} target
 */
const targetIssue = (target) => (/^#?\d+$/.test(target) ? Number(target.replace("#", "")) : null);

/**
 * Whether a job works on its whole bundle rather than one part: a brainstorm
 * of its idea, or a draft or revise. Its pill goes on the bundle's card (or
 * its row's header), as a draft's does.
 * @param {Pick<Job, "command">} job
 */
export const namesBundle = (job) =>
  job.command === "brainstorm" || job.command === "draft" || job.command === "revise";

/**
 * Whether a job names a part: its issue number, or its draft's path or file.
 * A brainstorm, draft or revise names the whole bundle, not one part (namesBundle).
 * @param {Job} job
 * @param {Part} part
 */
export function namesPart(job, part) {
  if (namesBundle(job)) return false;
  const t = job.target;
  if (part.issue != null && targetIssue(t) === part.issue) return true;
  if (!part.file || !part.path) return false;
  return t === part.path || t === part.file || t.endsWith(`/${part.path}`);
}

/**
 * Whether a job is a build of a part's issue that is running or waiting.
 * @param {Job} job
 * @param {Part} part
 */
const building = (job, part) =>
  job.command === "build" &&
  job.state !== "done" &&
  part.issue != null &&
  targetIssue(job.target) === part.issue;

/**
 * A part's column: none (null) once its PR is merged, as merged parts have no
 * card; building while a build of its issue is running or waiting; toMerge
 * (Ready to Merge) while its PR is open, whatever its run's state; building
 * once it has a run (its PR closed, or none known); toBuild (Ready to Build)
 * once it has an issue, else drafting while its bundle is being drafted or
 * revised (`drafting`), else toBuild too, as a draft not posted yet (its
 * step there is Post, not Build: nextAction).
 * @param {Part} part
 * @param {Job[]} [jobs]
 * @param {boolean} [drafting]
 * @returns {Column | null}
 */
export function partColumn(part, jobs = [], drafting = false) {
  if (part.pr?.state === "MERGED") return null;
  if (jobs.some((j) => building(j, part))) return "building";
  if (part.pr?.state === "OPEN") return "toMerge";
  if (part.run) return "building";
  if (part.issue != null) return "toBuild";
  return drafting ? "drafting" : "toBuild";
}

/**
 * The open issues a part's Blocked by names.
 * @param {Part} part
 * @param {Set<number>} open
 */
export const blockers = (part, open) => (part.blockedBy ?? []).filter((n) => open.has(n));

/**
 * A row's "n parts · n merged" (merged parts have no card but still count)
 * and cost: the sum of its parts' latest build runs' costs; earlier runs and
 * draft and revise jobs are not counted.
 * @param {Bundle} bundle
 */
export function rowSummary(bundle) {
  return {
    parts: bundle.parts.length,
    merged: bundle.parts.filter((p) => p.pr?.state === "MERGED").length,
    cost: bundle.parts.reduce((sum, p) => sum + (p.run?.cost ?? 0), 0),
  };
}

/** @returns {Cells} */
const emptyCells = () =>
  /** @type {Cells} */ (Object.fromEntries(COLUMNS.map((c) => [c, { cards: [] }])));

/**
 * The jobs whose `ref` finds `bundle` among `list`.
 * @param {Bundle[]} list
 * @param {Bundle} bundle
 * @param {Job[]} jobs
 */
const bundleJobs = (list, bundle, jobs) =>
  jobs.filter((j) => j.ref && findBundle(list, j.ref) === bundle);

/**
 * The board. Archived bundles (listed on the Archived screen) and merged ones
 * (every part's PR merged; on the Merged screen) are left off, row or card.
 * Rows are the bundles of two or more parts with any part posted, newest
 * first, with a card for each part not merged yet in its part's column, so a
 * part left unposted sits in Ready to Build (Drafting while its bundle is
 * drafted or revised); the rest (not posted, or of one part) are cards in the
 * top row, newest first within each column ("newest" is byUpdated's order).
 * A draft or revise never moves a posted part. A draft or revise names a
 * whole bundle, not one part, so in a row a waiting one marks only the row's
 * header (`waiting`), while on a top-row card it marks the card.
 * A part on the build queue (`queue`) stays in Ready to Build, with its
 * entry as its card's `queued`; it moves to Building when the server starts
 * its build, as any build does. There is no Queued column.
 * @param {Bundle[]} list every bundle, archived ones included (a job's ref may name one)
 * @param {Job[]} jobs
 * @param {Iterable<number>} openIssues
 * @param {QueueEntry[]} [queue] the build queue (GET /api/queue), empty by default
 * @returns {{ top: Cells, rows: Row[] }}
 */
export function board(list, jobs, openIssues, queue = []) {
  const open = new Set(openIssues);
  const top = emptyCells();
  /** @type {Row[]} */
  const rows = [];
  for (const bundle of byUpdated(list)) {
    if (bundle.stage === "archived" || bundle.stage === "merged") continue;
    const own = bundleJobs(list, bundle, jobs);
    // Being drafted: a draft or revise of the bundle is running or waiting.
    const drafting = own.some(
      (j) => (j.command === "draft" || j.command === "revise") && j.state !== "done",
    );
    const anyPosted = bundle.parts.some((p) => p.issue != null);
    if (anyPosted && bundle.parts.length > 1) {
      const cells = emptyCells();
      for (const part of bundle.parts) {
        const partJobs = jobs.filter((j) => namesPart(j, part));
        const column = partColumn(part, jobs, drafting);
        if (!column) continue;
        cells[column].cards.push({
          key: `${bundle.key}:${part.file ?? part.issue ?? part.run?.dir ?? part.part}`,
          bundle,
          part,
          column,
          jobs: partJobs,
          waiting: partJobs.some((j) => j.state === "waiting"),
          blockedBy: blockers(part, open),
          queued: queuedFor(part, queue),
        });
      }
      rows.push({
        key: bundle.key,
        bundle,
        ...rowSummary(bundle),
        waiting: own.some((j) => j.state === "waiting"),
        jobs: own.filter(namesBundle),
        cells,
      });
      continue;
    }
    const part = bundle.parts.length === 1 ? bundle.parts[0] : null;
    // Nothing posted: Drafting while being drafted, else Ideas with no draft
    // yet, else Ready to Build, as a draft to post.
    /** @type {Column | null} */
    const column = !anyPosted
      ? drafting
        ? "drafting"
        : bundle.stage === "idea"
          ? "ideas"
          : "toBuild"
      : partColumn(/** @type {Part} */ (part), jobs);
    if (!column) continue;
    const cardJobs = jobs.filter((j) => own.includes(j) || (part && namesPart(j, part)));
    top[column].cards.push({
      key: bundle.key,
      bundle,
      part,
      column,
      jobs: cardJobs,
      waiting: cardJobs.some((j) => j.state === "waiting"),
      blockedBy: part ? blockers(part, open) : [],
      queued: queuedFor(part, queue),
    });
  }
  return { top, rows };
}

/**
 * How many jobs wait for answers.
 * @param {Job[]} jobs
 */
export const waitingCount = (jobs) => jobs.filter((j) => j.state === "waiting").length;

/**
 * The jobs that have not ended (running or waiting), in their order: those a
 * card or a row's header shows a pill for. Ended jobs stay on the job list
 * until "Clear finished" but get no pill.
 * @param {Job[]} jobs
 */
export const liveJobs = (jobs) => jobs.filter((j) => j.state !== "done");

/**
 * A job pill's text: its command and its state, as "build · running".
 * @param {Job} job
 */
export const jobPillText = (job) => `${job.command} · ${job.state}`;

/**
 * A bundle's heading: its idea's title, else its issue's number, else its key.
 * @param {Bundle} bundle
 */
export function bundleTitle(bundle) {
  const idea = bundle.idea;
  if (idea?.title) return idea.title;
  if (idea?.kind === "issue") return `#${idea.number}`;
  return bundle.key;
}

/**
 * How many parts a top-row card's split has: its bundle's part count when the
 * card has no part of its own and its bundle has two or more (a split with
 * nothing posted), else null (a one-part card, an idea, a swimlane's card).
 * @param {Card} card
 * @returns {number | null}
 */
export function splitParts(card) {
  const n = card.bundle.parts.length;
  return card.part == null && n >= 2 ? n : null;
}

/**
 * Where a card is, for the side panel and the answer drawer: "idea", "idea · drafting" (an idea
 * whose draft job runs or waits), "draft" (a written draft of one part, in
 * Ready to Build or in Drafting while drafted again or revised),
 * "draft · 2 parts" (a split with nothing posted, likewise), "part 3 of 4 ·
 * draft" or "part 3 of 4 · posted as #90" ("posted as #90" for a bundle of
 * one part).
 * @param {Card} card
 */
export function cardPlace(card) {
  const { part } = card;
  if (card.column === "ideas") return "idea";
  if (card.column === "drafting" && card.bundle.stage === "idea") return "idea · drafting";
  const n = splitParts(card);
  if (n != null) return `draft · ${n} parts`;
  if (!part) return "draft";
  const of = part.of > 1 ? `part ${part.part} of ${part.of}` : "";
  const state = part.issue != null ? `posted as #${part.issue}` : "draft";
  return of ? `${of} · ${state}` : state;
}

/**
 * The card's next step, for the side panel's button: answer its waiting job;
 * else unqueue a part on the build queue (`queued`); else draft an idea, post a draft in Ready to Build (a card with no
 * part, a split with nothing posted, or whose part has no issue), or build a posted part in
 * Ready to Build, or rebuild one whose run ended without a merged PR (in
 * Building) or one in Ready to Merge; none while a build runs, or while a card is in Drafting (its draft or revise runs).
 * Only a top-row card can show a waiting draft or revise's answer: a row's
 * part cards never hold those jobs. `disabled` when its part is blocked by an
 * open issue (the side panel does not use it: the button stays enabled, so
 * the dialog's refusal can be reached).
 * @param {Card} card
 * @returns {{ action: "answer", job: Job, disabled: boolean }
 *   | { action: "draft" | "post" | "build" | "unqueue", disabled: boolean } | null}
 */
export function nextAction(card) {
  const disabled = card.blockedBy.length > 0;
  const waiting = card.jobs.find((j) => j.state === "waiting");
  if (waiting) return { action: "answer", job: waiting, disabled: false };
  if (card.queued) return { action: "unqueue", disabled: false };
  if (card.column === "ideas") return { action: "draft", disabled };
  if (card.column === "drafting") return null;
  if (card.column === "toBuild" && card.part?.issue == null) return { action: "post", disabled };
  if (card.column === "toBuild" || card.column === "toMerge") return { action: "build", disabled };
  if (card.column === "building") {
    const running = card.jobs.some((j) => j.command === "build" && j.state !== "done");
    if (card.part?.run && !running) return { action: "build", disabled };
  }
  return null;
}

/**
 * The label of the button that builds a part: "Build again…" once it has been
 * built (it has a run, whatever the run's state and whether or not its PR is
 * still open, or it has an open PR, as one from a run in another checkout
 * does), else "Build…". Used by the bundle view's part step (PartStep) and
 * its packet tools (PartButtons).
 * @param {Part | null | undefined} part
 */
export const buildLabel = (part) =>
  part?.run || part?.pr?.state === "OPEN" ? "Build again…" : "Build…";

/**
 * The source a bundle drafts from: its local idea's path or its issue's
 * number, else "".
 * @param {Bundle} bundle
 */
export const draftSource = (bundle) =>
  bundle.idea?.kind === "local"
    ? bundle.idea.path
    : bundle.idea?.kind === "issue"
      ? String(bundle.idea.number)
      : "";

/**
 * The step a card dropped on `column` starts, for the board's drag and drop:
 * "draft" for an idea (with a source to draft from) dropped on Drafting,
 * "build" for a part in Ready to Build (with an issue) dropped on Building,
 * else null, and the card snaps back (a draft in Ready to Build with no issue
 * included: it must be posted before it can be built). A Building card dropped on Building is null too:
 * a rebuild is the bundle view's "Build again…" button's job. Nothing may be dropped on Ready
 * to Merge, and a Ready to Merge card dropped anywhere is null. Blocked parts still give
 * "build", so the drop opens the confirm dialog, which refuses.
 * @param {Card} card
 * @param {Column} column
 * @returns {"draft" | "build" | null}
 */
export function dropStep(card, column) {
  if (card.column === "ideas" && column === "drafting" && draftSource(card.bundle)) return "draft";
  if (card.column === "toBuild" && column === "building" && card.part?.issue != null)
    return "build";
  return null;
}

/**
 * The part a card's Post posts: its own part with a draft, else its bundle's
 * first draft not posted yet, else null.
 * @param {Card} card
 * @returns {Part | null}
 */
export const postPart = (card) =>
  card.part?.file ? card.part : (card.bundle.parts.find((p) => p.file && p.issue == null) ?? null);

/** How many earlier runs an estimate goes by, the most recent. */
export const ESTIMATE_RUNS = 10;

/**
 * The middle of some numbers: the mean of the two middle ones for an even count.
 * @param {number[]} xs
 */
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/**
 * Roughly how long a step takes and what it costs, from the ESTIMATE_RUNS
 * most recent jobs of `command` that ended well (done, exit 0, not stopped,
 * with an end time): the median time taken, the median cost and how many
 * runs they come from. Null when there are none.
 * @param {string} command
 * @param {Job[]} jobs
 * @returns {{ time: string, cost: number, runs: number } | null}
 */
export function stepEstimate(command, jobs) {
  const runs = jobs
    .filter(
      (j) =>
        j.command === command &&
        j.state === "done" &&
        j.exitCode === 0 &&
        !j.stopped &&
        j.endedAt != null,
    )
    .sort((a, b) => Number(b.endedAt) - Number(a.endedAt))
    .slice(0, ESTIMATE_RUNS);
  if (!runs.length) return null;
  return {
    time: duration(median(runs.map((j) => Number(j.endedAt) - j.startedAt))),
    cost: median(runs.map((j) => j.cost || 0)),
    runs: runs.length,
  };
}

/** What a build does. */
const BUILD_DOES = [
  "works in a separate worktree",
  "runs the checks",
  "opens a PR, ready for review when PR_READY and a draft otherwise (or comments on the issue when post is off)",
];

/**
 * A step the confirm dialog offers: its command and target, the part it acts
 * on (post's draft, build's part, when known), what it will do, its estimate,
 * and, for a build blocked by an open issue, a refusal naming the first one
 * and offering to build it instead. `parts` is the post's `parts` option: the
 * card's own part number, for a draft part's card in a bundle's row, which
 * posts only that part. `queue`, on the build of a part in Ready to Build
 * (blocked or not), is the Approve step beside it: approve the build and put
 * it on the build queue (POST /api/queue), labelled "Approve", or "Approve,
 * and build once #n is merged" for a part blocked by #n.
 * @typedef {{ command: "draft" | "post" | "build", target: string, part: Part | null,
 *   does: string[], estimate: ReturnType<typeof stepEstimate>,
 *   refusal: { issue: number, text: string, offer: string } | null,
 *   parts?: string, queue?: { command: "queue", target: string, label: string } | null }} StepPlan
 */

/**
 * A build of issue `issue`, refused while `blockedBy` names an open issue,
 * naming the first open issue its Blocked by names; with an Approve step
 * (`queue`) when `approvable` (its part is in Ready to Build with an issue, not queued).
 * @param {number} issue
 * @param {Part | null} part
 * @param {number[]} blockedBy
 * @param {Job[]} jobs
 * @param {boolean} [approvable]
 * @returns {StepPlan}
 */
const buildPlan = (issue, part, blockedBy, jobs, approvable = false) => {
  const n = blockedBy[0];
  return {
    command: "build",
    target: String(issue),
    part,
    does: BUILD_DOES,
    estimate: stepEstimate("build", jobs),
    refusal:
      n == null
        ? null
        : {
            issue: n,
            text: `blocked by #${n}, which isn't merged yet, so build would stop without doing anything`,
            offer: `Build #${n} instead`,
          },
    queue: approvable
      ? {
          command: "queue",
          target: String(issue),
          label: n == null ? "Approve" : `Approve, and build once #${n} is merged`,
        }
      : null,
  };
};

/**
 * The confirm dialog's plan for a card's next step (nextAction): draft from
 * the idea's source, post the draft's path, or build the part's issue (with
 * an Approve step for a part in Ready to Build not queued yet). A queued
 * part's plan (its next step is Unqueue) is its build now, with no Approve,
 * so a queued card dropped on Building can still be built at once. Null when
 * the next step is none or Answer, or cannot be taken from the card (no
 * source, draft or issue).
 * @param {Card} card
 * @param {Job[]} jobs
 * @returns {StepPlan | null}
 */
export function stepPlan(card, jobs) {
  const next = nextAction(card);
  if (next?.action === "draft") {
    const target = draftSource(card.bundle);
    if (!target) return null;
    return {
      command: "draft",
      target,
      part: null,
      does: [
        "reads the idea and the repository",
        "writes a task packet (or a split of several) to .factory/packets/",
        "may ask you questions as it goes",
        "opens a GitHub issue labelled factory from it (every part of a split), so it lands in Ready to Build",
        "Others with access to the repository will see it.",
      ],
      estimate: stepEstimate("draft", jobs),
      refusal: null,
    };
  }
  if (next?.action === "post") {
    const part = postPart(card);
    if (!part?.path) return null;
    // A draft part's own card in a bundle's row posts that part alone.
    if (card.part === part && part.of > 1 && part.issue == null)
      return {
        command: "post",
        target: part.path,
        part,
        parts: String(part.part),
        does: [
          `Open one GitHub issue, labelled factory, from part ${part.part} of ${part.of}; the other drafts stay as they are.`,
          "Others with access to the repository will see it.",
        ],
        estimate: stepEstimate("post", jobs),
        refusal: null,
      };
    return {
      command: "post",
      target: part.path,
      part,
      does: [
        part.issue
          ? `Write this draft to issue #${part.issue} on GitHub.`
          : "Open a new GitHub issue, labelled factory, from this draft.",
        "Others with access to the repository will see it.",
      ],
      estimate: stepEstimate("post", jobs),
      refusal: null,
    };
  }
  if ((next?.action === "build" || next?.action === "unqueue") && card.part?.issue != null)
    return buildPlan(
      card.part.issue,
      card.part,
      card.blockedBy,
      jobs,
      card.column === "toBuild" && card.part.issue != null && !card.queued,
    );
  return null;
}

/**
 * The plan for "Build #n instead": a build of issue `n`, through its card
 * when one is on the board (so a blocker blocked in turn is refused in turn,
 * and one in Ready to Build with an issue and not queued can be approved), else of `n` alone.
 * @param {number} n
 * @param {Card[]} cards the board's cards
 * @param {Job[]} jobs
 * @returns {StepPlan}
 */
export function blockerPlan(n, cards, jobs) {
  const card = cards.find((c) => c.part?.issue === n);
  return buildPlan(
    n,
    card?.part ?? null,
    card?.blockedBy ?? [],
    jobs,
    card?.column === "toBuild" && card.part?.issue != null && !card.queued,
  );
}
