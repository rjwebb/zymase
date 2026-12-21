// @ts-check
/**
 * The Bundles board: columns for the stages (Ideas, Drafting, Ready to
 * Build, Building, Ready to Merge) and one card per bundle, as each bundle
 * has at most one packet (a draft that writes several packets makes a bundle,
 * and so a card, of each). Merged and archived bundles are left off; the
 * Merged and Archived views list them. Built from the bundles (work.mjs), the
 * job list (GET /api/jobs) and the open issues (the keys of GET /api/ideas's
 * `issueTimes`: the server's copy of the open issues), and the build queue
 * (GET /api/queue). Pure, so it is tested without a DOM. There are no stage
 * chips: a card's column is its stage. There is no Ready to Review column: a
 * draft not posted yet sits in Ready to Build beside the posted packets, with
 * Post as its step until it has an issue, then Build. A card names what it is
 * blocked by: the open issues its packet's Blocked by names, and the sibling
 * drafts not posted yet that it names as `#draft-<key>`.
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
 * A card: a bundle, with `part` its packet (or null for an idea not drafted
 * yet). `jobs` are its jobs, oldest first: those whose target names its
 * packet (namesPart) and those whose bundle is the card's; `waiting` whether
 * one of them waits for answers; `blockedBy` the open issues its packet's
 * Blocked by (`blockedBy` on GET /api/packets) names; `blockedByDrafts` the
 * drafts it names as `#draft-<key>` that have no issue yet (draftBlockers),
 * each `{ key, title }`; `queued` its packet's approved build on the build
 * queue (GET /api/queue): when it was approved and why it waits (`waiting`,
 * the server's reason, such as "blocked by #9", or null when it starts at the
 * queue's next run), or null when it is not queued.
 * @typedef {{ key: string, title: string }} DraftBlocker
 * @typedef {{ key: string, bundle: Bundle, part: Part | null, column: Column, jobs: Job[],
 *   waiting: boolean, blockedBy: number[], blockedByDrafts: DraftBlocker[],
 *   queued: Queued | null }} Card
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
 * The issue number a job's target names (`12` or `#12`), or null.
 * @param {string} target
 */
const targetIssue = (target) => (/^#?\d+$/.test(target) ? Number(target.replace("#", "")) : null);

/**
 * Whether a job works on its whole bundle rather than its packet: a draft
 * or revise. Its pill goes on the bundle's card, as any job's does.
 * @param {Pick<Job, "command">} job
 */
export const namesBundle = (job) => job.command === "draft" || job.command === "revise";

/**
 * Whether a job names a packet: its issue number, or its draft's path or file.
 * A draft or revise names the whole bundle, not its packet (namesBundle).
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
 * The drafts a packet's Blocked by names as `#draft-<key>` that are not
 * posted yet: for each key, the draft in `list` whose file is `<key>.md`, when
 * it has no issue, as `{ key, title }` (its title, else its file). A posted
 * draft is left out (its issue is then a blocker like any other, once the
 * Blocked by names it), and so is a key with no draft here.
 * @param {Part | null} part
 * @param {Bundle[]} list
 * @returns {DraftBlocker[]}
 */
export function draftBlockers(part, list) {
  /** @type {DraftBlocker[]} */
  const out = [];
  for (const key of part?.blockedByDrafts ?? []) {
    const draft = list.flatMap((b) => b.parts).find((p) => p.file === `${key}.md`);
    if (draft?.file && draft.issue == null) out.push({ key, title: draft.title || draft.file });
  }
  return out;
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
 * The board: one card per bundle, in its column, newest first within each
 * column ("newest" is byUpdated's order). Archived bundles (listed on the
 * Archived screen) and merged ones (its PR merged; on the Merged screen) are
 * left off. A bundle not posted is in Drafting while it is drafted or
 * revised, else in Ideas with no draft yet, else in Ready to Build, as a
 * draft to post; a posted one is in its packet's column (partColumn), so a
 * draft or revise never moves it. A draft blocked by a sibling draft not
 * posted yet lists it in `blockedByDrafts` and can still be posted.
 * A packet on the build queue (`queue`) stays in Ready to Build, with its
 * entry as its card's `queued`; it moves to Building when the server starts
 * its build, as any build does. There is no Queued column.
 * @param {Bundle[]} list every bundle, archived ones included (a job's ref may name one)
 * @param {Job[]} jobs
 * @param {Iterable<number>} openIssues
 * @param {QueueEntry[]} [queue] the build queue (GET /api/queue), empty by default
 * @returns {{ top: Cells }}
 */
export function board(list, jobs, openIssues, queue = []) {
  const open = new Set(openIssues);
  const top = emptyCells();
  for (const bundle of byUpdated(list)) {
    if (bundle.stage === "archived" || bundle.stage === "merged") continue;
    const own = bundleJobs(list, bundle, jobs);
    // Being drafted: a draft or revise of the bundle is running or waiting.
    const drafting = own.some(
      (j) => (j.command === "draft" || j.command === "revise") && j.state !== "done",
    );
    const part = bundle.parts[0] ?? null;
    /** @type {Column | null} */
    const column =
      part?.issue != null
        ? partColumn(part, jobs)
        : drafting
          ? "drafting"
          : bundle.stage === "idea"
            ? "ideas"
            : "toBuild";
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
      blockedByDrafts: draftBlockers(part, list),
      queued: queuedFor(part, queue),
    });
  }
  return { top };
}

/**
 * How many jobs wait for answers.
 * @param {Job[]} jobs
 */
export const waitingCount = (jobs) => jobs.filter((j) => j.state === "waiting").length;

/**
 * The jobs that have not ended (running or waiting), in their order: those a
 * card shows a pill for. Ended jobs stay on the job list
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
 * Where a card is, for the answer drawer: "idea", "idea · drafting" (an idea
 * whose draft job runs or waits), "draft" (a written draft, in Ready to Build
 * or in Drafting while drafted again or revised) or "posted as #90".
 * @param {Card} card
 */
export function cardPlace(card) {
  if (card.column === "ideas") return "idea";
  if (card.column === "drafting" && card.bundle.stage === "idea") return "idea · drafting";
  if (card.part?.issue != null) return `posted as #${card.part.issue}`;
  return "draft";
}

/**
 * The card's next step, for the confirm dialog (opened by a drop on the
 * board, by the card's step button, or by the bundle view's Approve; see
 * stepButton): answer its waiting job;
 * else unqueue a packet on the build queue (`queued`); else draft an idea,
 * post a draft in Ready to Build (one with no issue), or build a posted packet
 * in Ready to Build, or rebuild one whose run ended without a merged PR (in
 * Building) or one in Ready to Merge; none while a build runs, or while a
 * card is in Drafting (its draft or revise runs). `disabled` only when its
 * packet is blocked by an open issue, not by a sibling draft not posted yet
 * (`blockedByDrafts`), which does not stop a post (the dialog does not use
 * it: its button stays enabled, so the dialog's refusal can be reached).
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
 * The packet a card's Post posts: the card's own, when it has a draft, else null.
 * @param {Card} card
 * @returns {Part | null}
 */
export const postPart = (card) => (card.part?.file ? card.part : null);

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

/** The local steps always run, regardless of posting. */
const BUILD_LOCAL = ["works in a separate worktree", "runs the checks"];
const DRAFT_LOCAL = [
  "reads the idea and the repository",
  "writes a task packet to .factory/packets/ (or several, each a bundle of its own)",
  "may ask you questions as it goes",
];

/**
 * A step the confirm dialog offers: its command and target, the part it acts
 * on (post's draft, build's part, when known), what it will do, its estimate,
 * and, for a build blocked by an open issue, a refusal naming the first one
 * and offering to build it instead. `queue`, on the build of a packet in
 * Ready to Build (blocked or not), is the Approve step beside it: approve the
 * build and put it on the build queue (POST /api/queue), labelled "Approve",
 * or "Approve, and build once #n is merged" for a packet blocked by #n.
 * @typedef {{ command: "draft" | "post" | "build", target: string, part: Part | null,
 *   does: string[], estimate: ReturnType<typeof stepEstimate>,
 *   refusal: { issue: number, text: string, offer: string } | null,
 *   queue?: { command: "queue", target: string, label: string } | null }} StepPlan
 */

/**
 * A build of issue `issue`, refused while `blockedBy` names an open issue,
 * naming the first open issue its Blocked by names; with an Approve step
 * (`queue`) when `approvable` (its part is in Ready to Build with an issue, not queued).
 * The confirm dialog shows it whether it opened from a drop or from a click
 * (the card's step button or the bundle view's Approve).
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
    does: [...BUILD_LOCAL, "opens a PR (a draft unless PR_READY) or comments on the GitHub issue"],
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
 * the idea's source, post the draft's path (it posts that draft alone), or
 * build the packet's issue (with an Approve step for a packet in Ready to
 * Build not queued yet). The dialog opens from a drop on the board or from a
 * click (the card's step button, or the bundle view's Approve; stepButton),
 * with the same plan either way. A queued packet's plan (its next step is
 * Unqueue) is its build now, with no Approve,
 * so a queued card dropped on Building can still be built at once (a queued
 * card has no step button). Null when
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
        ...DRAFT_LOCAL,
        "opens a GitHub issue labelled factory from each packet, so it lands in Ready to Build",
        "Others with access to the repository will see it.",
      ],
      estimate: stepEstimate("draft", jobs),
      refusal: null,
    };
  }
  if (next?.action === "post") {
    const part = postPart(card);
    if (!part?.path) return null;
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
 * A step plan starts with posting enabled. When the checkbox is cleared,
 * the last effects (the GitHub writes) are replaced with the local outcome.
 * @param {StepPlan} plan
 * @param {boolean} post
 */
export function stepEffects(plan, post) {
  if (post || plan.command === "post") return plan.does;
  if (plan.command === "build") return [...BUILD_LOCAL, "keeps the build local"];
  return [...DRAFT_LOCAL, "saves the drafts locally without posting to GitHub"];
}

/**
 * The button that opens a card's step dialog by a click, the keyboard path to
 * what a drop on the board does: on the card itself, beside the card's
 * button, and (when `approve`) in the bundle view beside its build step.
 * "Approve…" for a packet in Ready to Build with an issue and not queued
 * (its dialog shows Build now and Approve), or "Approve, and build once #n is
 * merged…" when it is blocked by open #n (its dialog shows the refusal and
 * Approve); else "Draft…", "Post…" or the part's buildLabel ("Build…", or
 * "Build again…" for a built part). Never disabled: the dialog shows any
 * refusal. Null when the card has no next step, or its next step is Answer
 * (the card has "Answer n questions") or Unqueue (a queued card shows Queued
 * and why it waits; Unqueue stays in the bundle view), or when there is no
 * plan for it (stepPlan).
 * @param {Card} card
 * @param {Job[]} jobs
 * @returns {{ label: string, approve: boolean } | null}
 */
export function stepButton(card, jobs) {
  const next = nextAction(card);
  if (!next || next.action === "answer" || next.action === "unqueue") return null;
  const plan = stepPlan(card, jobs);
  if (!plan) return null;
  if (plan.queue) return { label: `${plan.queue.label}…`, approve: true };
  if (plan.command === "draft") return { label: "Draft…", approve: false };
  if (plan.command === "post") return { label: "Post…", approve: false };
  return { label: buildLabel(card.part), approve: false };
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

/** A packet's own title takes precedence when several bundles share an idea.
 * @param {Card} card */
export const cardTitle = (card) => card.part?.title || bundleTitle(card.bundle);

/**
 * Filter displayed cards only. Keep the full board for blocker checks, the
 * answer drawer and open dialogs even when a search hides their cards.
 * @param {Card} card
 * @param {string} query
 */
export function matchesCard(card, query) {
  const { bundle, part, key } = card;
  const term = query.trim().toLowerCase();
  const issue = bundle.idea?.kind === "issue" ? bundle.idea.number : null;
  const numbers = [issue, part?.issue, part?.pr?.number];
  if (/^#?\d+$/.test(term)) return numbers.includes(Number(term.replace("#", "")));
  return [bundle.id, key, bundle.idea?.title, part?.file, cardTitle(card)].some((s) =>
    s?.toLowerCase().includes(term),
  );
}
