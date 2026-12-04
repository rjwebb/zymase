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
    /** @type {Column} */
    const column = !anyPosted
      ? bundle.stage === "idea"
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
 * Where a card is, for the side panel: "idea", "draft", "part 3 of 4 · draft"
 * or "part 3 of 4 · posted as #90" ("posted as #90" for a bundle of one part).
 * @param {Card} card
 */
export function cardPlace(card) {
  const { part } = card;
  if (card.column === "ideas") return "idea";
  if (!part) return "draft";
  const of = part.of > 1 ? `part ${part.part} of ${part.of}` : "";
  const state = part.issue != null ? `posted as #${part.issue}` : "draft";
  return of ? `${of} · ${state}` : state;
}

/**
 * The card's next step, for the side panel's button: answer its waiting job;
 * else draft an idea, post a draft, or build a posted part (or one whose run
 * ended without a merged PR); none once merged or while a build runs.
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
  if (card.column === "drafting") return { action: "post", disabled };
  if (card.column === "posted") return { action: "build", disabled };
  if (card.column === "building") {
    const running = card.jobs.some((j) => j.command === "build" && j.state !== "done");
    if (card.part?.run && !running) return { action: "build", disabled };
  }
  return null;
}
