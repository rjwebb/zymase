// @ts-check
/**
 * The Bundles board: columns for the stages (Ideas, Drafting, Posted,
 * Building, Merged), a shared top row for the ideas and drafts not posted yet
 * and the bundles of one part, and a row (a swimlane) for each bundle of two
 * or more parts once any of them is posted, with a card per part. Built from
 * the bundles (work.mjs), the job list (GET /api/jobs) and the open issues
 * (the keys of GET /api/ideas's `issueTimes`). Pure, so it is tested without
 * a DOM.
 */
import { duration } from "./jobs.mjs";
import { byUpdated, findBundle } from "./work.mjs";

/** The board's columns, in order. */
export const COLUMNS = /** @type {const} */ (["ideas", "drafting", "posted", "building", "merged"]);

/** The column headings. */
export const COLUMN_TITLES = {
  ideas: "Ideas",
  drafting: "Drafting",
  posted: "Posted",
  building: "Building",
  merged: "Merged",
};

/** How many cards a row's Merged cell shows, the most recent first. */
export const MERGED_CAP = 5;

/**
 * @typedef {(typeof COLUMNS)[number]} Column
 * @typedef {import("./work.mjs").Bundle} Bundle
 * @typedef {import("./work.mjs").Part} Part
 * @typedef {import("./jobs.mjs").Job & { ref?: string | null }} Job
 */

/**
 * A card: a bundle of no posted part or of one part (`part` is its one part,
 * or null), or one part of a bundle's row. `jobs` are its jobs, oldest first;
 * `waiting` whether one of them waits for answers; `blockedBy` the open issues
 * its part's Blocked by names.
 * @typedef {{ key: string, bundle: Bundle, part: Part | null, column: Column, jobs: Job[],
 *   waiting: boolean, blockedBy: number[] }} Card
 */

/**
 * A cell's cards, and how many more there are past the cap (Merged only).
 * @typedef {{ cards: Card[], more: number }} Cell
 * @typedef {Record<Column, Cell>} Cells
 */

/**
 * A bundle's row: its parts' cards, the count of its parts and of those
 * merged, its cost (its parts' latest build runs'), and whether any of its
 * jobs waits for answers.
 * @typedef {{ key: string, bundle: Bundle, parts: number, merged: number, cost: number,
 *   waiting: boolean, cells: Cells }} Row
 */

/**
 * The issue number a job's target names (`12` or `#12`), or null.
 * @param {string} target
 */
const targetIssue = (target) => (/^#?\d+$/.test(target) ? Number(target.replace("#", "")) : null);

/**
 * Whether a job names a part: its issue number, or its draft's path or file.
 * A draft or revise names the whole bundle, not one part.
 * @param {Job} job
 * @param {Part} part
 */
export function namesPart(job, part) {
  if (job.command === "draft" || job.command === "revise") return false;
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
 * A part's column: merged once its PR is merged, building once it has a run
 * or a build of its issue is running or waiting, posted once it has an issue,
 * else drafting.
 * @param {Part} part
 * @param {Job[]} [jobs]
 * @returns {Column}
 */
export function partColumn(part, jobs = []) {
  if (part.pr?.state === "MERGED") return "merged";
  if (part.run || jobs.some((j) => building(j, part))) return "building";
  if (part.issue != null) return "posted";
  return "drafting";
}

/**
 * The open issues a part's Blocked by names.
 * @param {Part} part
 * @param {Set<number>} open
 */
export const blockers = (part, open) => (part.blockedBy ?? []).filter((n) => open.has(n));

/**
 * A row's "n parts · n merged" and cost: its parts' latest build runs' costs.
 * @param {Bundle} bundle
 * @param {Job[]} [jobs]
 */
export function rowSummary(bundle, jobs = []) {
  return {
    parts: bundle.parts.length,
    merged: bundle.parts.filter((p) => partColumn(p, jobs) === "merged").length,
    cost: bundle.parts.reduce((sum, p) => sum + (p.run?.cost ?? 0), 0),
  };
}

/** An ISO 8601 time in ms, or null. @param {string | null | undefined} iso */
const ms = (iso) => {
  const t = iso ? Date.parse(iso) : Number.NaN;
  return Number.isNaN(t) ? null : t;
};

/** How recent a card is, for the Merged cap: its PR's update, else its bundle's. @param {Card} card */
const recency = (card) => ms(card.part?.pr?.updatedAt) ?? card.bundle.updated ?? -Infinity;

/** @returns {Cells} */
const emptyCells = () =>
  /** @type {Cells} */ (Object.fromEntries(COLUMNS.map((c) => [c, { cards: [], more: 0 }])));

/**
 * Caps each Merged cell at MERGED_CAP, the most recent first.
 * @param {Cells} cells
 */
const capMerged = (cells) => {
  const all = [...cells.merged.cards].sort((a, b) => recency(b) - recency(a));
  cells.merged = { cards: all.slice(0, MERGED_CAP), more: Math.max(0, all.length - MERGED_CAP) };
  return cells;
};

/**
 * The jobs whose `ref` finds `bundle` among `list`.
 * @param {Bundle[]} list
 * @param {Bundle} bundle
 * @param {Job[]} jobs
 */
const bundleJobs = (list, bundle, jobs) =>
  jobs.filter((j) => j.ref && findBundle(list, j.ref) === bundle);

/**
 * The board. Archived bundles are left off. Rows are the bundles of two or
 * more parts with any part posted, newest first; the rest are cards in the
 * top row, newest first within each column. Each row's Merged cell, the top
 * row's included, keeps its MERGED_CAP most recent cards.
 * @param {Bundle[]} list every bundle, archived ones included (a job's ref may name one)
 * @param {Job[]} jobs
 * @param {Iterable<number>} openIssues
 * @returns {{ top: Cells, rows: Row[] }}
 */
export function board(list, jobs, openIssues) {
  const open = new Set(openIssues);
  const top = emptyCells();
  /** @type {Row[]} */
  const rows = [];
  for (const bundle of byUpdated(list)) {
    if (bundle.stage === "archived") continue;
    const own = bundleJobs(list, bundle, jobs);
    const anyPosted = bundle.parts.some((p) => p.issue != null);
    if (anyPosted && bundle.parts.length > 1) {
      const cells = emptyCells();
      for (const part of bundle.parts) {
        const partJobs = jobs.filter((j) => namesPart(j, part));
        const column = partColumn(part, jobs);
        cells[column].cards.push({
          key: `${bundle.key}:${part.file ?? part.issue ?? part.run?.dir ?? part.part}`,
          bundle,
          part,
          column,
          jobs: partJobs,
          waiting: partJobs.some((j) => j.state === "waiting"),
          blockedBy: blockers(part, open),
        });
      }
      rows.push({
        key: bundle.key,
        bundle,
        ...rowSummary(bundle, jobs),
        waiting: own.some((j) => j.state === "waiting"),
        cells: capMerged(cells),
      });
      continue;
    }
    const part = bundle.parts.length === 1 ? bundle.parts[0] : null;
    // An idea whose draft job is running or waiting is in Drafting.
    const drafting = own.some((j) => j.command === "draft" && j.state !== "done");
    /** @type {Column} */
    const column = !anyPosted
      ? bundle.stage === "idea" && !drafting
        ? "ideas"
        : "drafting"
      : partColumn(/** @type {Part} */ (part), jobs);
    const cardJobs = jobs.filter((j) => own.includes(j) || (part && namesPart(j, part)));
    top[column].cards.push({
      key: bundle.key,
      bundle,
      part,
      column,
      jobs: cardJobs,
      waiting: cardJobs.some((j) => j.state === "waiting"),
      blockedBy: part ? blockers(part, open) : [],
    });
  }
  return { top: capMerged(top), rows };
}

/**
 * How many jobs wait for answers.
 * @param {Job[]} jobs
 */
export const waitingCount = (jobs) => jobs.filter((j) => j.state === "waiting").length;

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
 * Where a card is, for the side panel: "idea", "idea · drafting" (an idea
 * whose draft job runs or waits), "draft", "part 3 of 4 · draft" or
 * "part 3 of 4 · posted as #90" ("posted as #90" for a bundle of one part).
 * @param {Card} card
 */
export function cardPlace(card) {
  const { part } = card;
  if (card.column === "ideas") return "idea";
  if (card.column === "drafting" && card.bundle.stage === "idea") return "idea · drafting";
  if (!part) return "draft";
  const of = part.of > 1 ? `part ${part.part} of ${part.of}` : "";
  const state = part.issue != null ? `posted as #${part.issue}` : "draft";
  return of ? `${of} · ${state}` : state;
}

/**
 * The card's next step, for the side panel's button: answer its waiting job;
 * else draft an idea, post a draft, or build a posted part (or one whose run
 * ended without a merged PR); none once merged, while a build runs, or while
 * an idea's draft runs (it is in Drafting with no draft yet).
 * `disabled` when its part is blocked by an open issue.
 * @param {Card} card
 * @returns {{ action: "answer", job: Job, disabled: boolean }
 *   | { action: "draft" | "post" | "build", disabled: boolean } | null}
 */
export function nextAction(card) {
  const disabled = card.blockedBy.length > 0;
  const waiting = card.jobs.find((j) => j.state === "waiting");
  if (waiting) return { action: "answer", job: waiting, disabled: false };
  if (card.column === "ideas") return { action: "draft", disabled };
  if (card.column === "drafting")
    return card.bundle.stage === "idea" ? null : { action: "post", disabled };
  if (card.column === "posted") return { action: "build", disabled };
  if (card.column === "building") {
    const running = card.jobs.some((j) => j.command === "build" && j.state !== "done");
    if (card.part?.run && !running) return { action: "build", disabled };
  }
  return null;
}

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
 * "build" for a posted part (with an issue) dropped on Building, else null,
 * and the card snaps back. A Building card dropped on Building is null too:
 * a rebuild is the side panel's button's job. Blocked parts still give
 * "build", so the drop opens the confirm dialog, which refuses.
 * @param {Card} card
 * @param {Column} column
 * @returns {"draft" | "build" | null}
 */
export function dropStep(card, column) {
  if (card.column === "ideas" && column === "drafting" && draftSource(card.bundle)) return "draft";
  if (card.column === "posted" && column === "building" && card.part?.issue != null) return "build";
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
  "opens a draft PR (or comments on the issue when post is off)",
];

/**
 * A step the confirm dialog offers: its command and target, the part it acts
 * on (post's draft, build's part, when known), what it will do, its estimate,
 * and, for a build blocked by an open issue, a refusal naming the first one
 * and offering to build it instead. `parts` is the post's `parts` option: the
 * card's own part number, for a draft part's card in a bundle's row, which
 * posts only that part.
 * @typedef {{ command: "draft" | "post" | "build", target: string, part: Part | null,
 *   does: string[], estimate: ReturnType<typeof stepEstimate>,
 *   refusal: { issue: number, text: string, offer: string } | null,
 *   parts?: string }} StepPlan
 */

/**
 * A build of issue `issue`, refused while `blockedBy` names an open issue.
 * @param {number} issue
 * @param {Part | null} part
 * @param {number[]} blockedBy
 * @param {Job[]} jobs
 * @returns {StepPlan}
 */
const buildPlan = (issue, part, blockedBy, jobs) => {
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
  };
};

/**
 * The confirm dialog's plan for a card's next step (nextAction): draft from
 * the idea's source, post the draft's path, or build the part's issue. Null
 * when the next step is none or Answer, or cannot be taken from the card (no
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
  if (next?.action === "build" && card.part?.issue != null)
    return buildPlan(card.part.issue, card.part, card.blockedBy, jobs);
  return null;
}

/**
 * The plan for "Build #n instead": a build of issue `n`, through its card
 * when one is on the board (so a blocker blocked in turn is refused in turn),
 * else of `n` alone.
 * @param {number} n
 * @param {Card[]} cards the board's cards
 * @param {Job[]} jobs
 * @returns {StepPlan}
 */
export function blockerPlan(n, cards, jobs) {
  const card = cards.find((c) => c.part?.issue === n);
  return buildPlan(n, card?.part ?? null, card?.blockedBy ?? [], jobs);
}
