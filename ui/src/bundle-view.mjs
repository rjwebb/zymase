// @ts-check
/**
 * What a bundle's view (Work.jsx's BundleBody) says about the bundle at a
 * glance: each part's status, what it waits on and its next step, the
 * one-line summary under the title, the stage strip, and which running or
 * waiting jobs it links from each part and from the summary. Built from the
 * bundle (work.mjs), the job list and the open issues, as the board is
 * (board.mjs), so a part's status matches its card's column. Pure, so it is
 * tested without a DOM.
 */
import { COLUMN_TITLES, COLUMNS, liveJobs, namesPart, partColumn } from "./board.mjs";
import { reviewing } from "./review.mjs";

/**
 * @typedef {import("./work.mjs").Bundle} Bundle
 * @typedef {import("./work.mjs").Part} Part
 * @typedef {import("./board.mjs").Job} Job
 */

/** The stage strip's steps: the board's columns, then Merged. */
export const STAGES = /** @type {const} */ ([...COLUMNS, "merged"]);

/** The stage strip's labels. */
export const STAGE_TITLES = { ...COLUMN_TITLES, merged: "Merged" };

/**
 * Whether a draft or revise of the bundle is running or waiting, from the
 * bundle's own jobs (those whose ref finds it).
 * @param {Job[]} own
 */
export const isDrafting = (own) =>
  own.some((j) => (j.command === "draft" || j.command === "revise") && j.state !== "done");

/**
 * A part's running or waiting jobs (liveJobs), those that name it (namesPart),
 * such as a build, post or check of it: PartPanel links each from the part
 * with a JobPill.
 * @param {Part} part
 * @param {Job[]} jobs
 */
export const partJobs = (part, jobs) => liveJobs(jobs).filter((j) => namesPart(j, part));

/**
 * The bundle's part numbers that a running or waiting post (liveJobs) is
 * posting: each post job that names any part of the bundle (namesPart). A
 * post without `parts` posts the whole split (or the one part of a one-part
 * draft), so every part's number; one with `parts` (as "1,3") posts only
 * those parts, so only the numbers it lists that are parts of the bundle.
 * PartPanel and Review disable a part's Post buttons while it is in here.
 * @param {Bundle} bundle
 * @param {Job[]} jobs
 * @returns {Set<number>}
 */
export function postingParts(bundle, jobs) {
  const numbers = new Set(bundle.parts.map((p) => p.part));
  /** @type {Set<number>} */
  const out = new Set();
  for (const job of liveJobs(jobs)) {
    if (job.command !== "post" || !bundle.parts.some((p) => namesPart(job, p))) continue;
    const parts = job.opts?.parts;
    if (parts) {
      for (const s of String(parts).split(",")) {
        const n = Number(s.trim());
        if (numbers.has(n)) out.add(n);
      }
    } else for (const n of numbers) out.add(n);
  }
  return out;
}

/**
 * The bundle's own running or waiting jobs that name none of its parts: a
 * draft or revise, or a post of the split from the review screen. BundleBody
 * links each from the summary line with a JobPill.
 * @param {Job[]} own the bundle's own jobs (those whose ref finds it)
 * @param {Part[]} parts the bundle's parts
 */
export const bundleJobs = (own, parts) =>
  liveJobs(own).filter((j) => !parts.some((p) => namesPart(j, p)));

/**
 * A part's status, a short label for its line: "draft" (in Ready to Build
 * with no issue yet), "drafting", "posted" (in Ready to Build with an issue,
 * no run yet), "building" (a build of it runs or waits),
 * "PR open", "PR closed" or "run <state>" (a run with no open PR), or
 * "merged". `column` is its board column (partColumn), null once merged.
 * @param {Part} part
 * @param {Job[]} jobs
 * @param {boolean} drafting
 * @returns {{ column: import("./board.mjs").Column | null, label: string }}
 */
export function partStatus(part, jobs, drafting) {
  const column = partColumn(part, jobs, drafting);
  if (column === null) return { column, label: "merged" };
  if (column === "building") {
    const running = jobs.some(
      (j) => j.command === "build" && j.state !== "done" && namesPart(j, part),
    );
    if (running) return { column, label: "building" };
    if (part.pr?.state === "CLOSED") return { column, label: "PR closed" };
    return { column, label: `run ${part.run?.state ?? "ended"}` };
  }
  if (column === "toMerge") return { column, label: "PR open" };
  if (column === "toBuild") return { column, label: part.issue != null ? "posted" : "draft" };
  return { column, label: "drafting" };
}

/**
 * What a part waits on, such as ["part 1"] or ["part 1 (#164)", "#90"]: the
 * parts its Blocked by names (`#part-<n>`) that are not merged, and the open
 * issues it names, each said as its part when a part of the bundle has it.
 * @param {Part} part
 * @param {Part[]} parts the bundle's parts
 * @param {Set<number>} open the open issues
 * @returns {string[]}
 */
export function partWaitsOn(part, parts, open) {
  /** @type {Map<number, string>} */
  const byPart = new Map();
  const other = [];
  for (const n of part.blockedByParts ?? []) {
    const sibling = parts.find((p) => p.part === n);
    if (sibling?.pr?.state === "MERGED") continue;
    if (sibling?.issue != null && !open.has(sibling.issue)) continue;
    byPart.set(n, sibling?.issue != null ? `part ${n} (#${sibling.issue})` : `part ${n}`);
  }
  for (const issue of part.blockedBy ?? []) {
    if (!open.has(issue)) continue;
    const sibling = parts.find((p) => p.issue === issue);
    if (sibling) byPart.set(sibling.part, `part ${sibling.part} (#${issue})`);
    else other.push(`#${issue}`);
  }
  return [...[...byPart.entries()].sort((a, b) => a[0] - b[0]).map(([, s]) => s), ...other];
}

/**
 * A part's next step, its line's button: "post" a draft in Ready to Build
 * with no issue yet (unless the bundle shows the review screen, which posts,
 * or it has no file), "build" a posted part or
 * rebuild one whose run ended with no open PR, "pr" (open its PR) while its PR
 * is open; null while it is drafted or built, once merged, and in an archived
 * bundle.
 * @param {Part} part
 * @param {Bundle} bundle
 * @param {Job[]} jobs
 * @param {boolean} drafting
 * @returns {"post" | "build" | "pr" | null}
 */
export function partNext(part, bundle, jobs, drafting) {
  if (bundle.stage === "archived" || bundle.archived) return null;
  const { column, label } = partStatus(part, jobs, drafting);
  if (column === "toBuild" && part.issue == null)
    return part.file && !reviewing(bundle) ? "post" : null;
  if (column === "toBuild") return "build";
  if (column === "building") return label === "building" ? null : "build";
  if (column === "toMerge") return part.pr ? "pr" : null;
  return null;
}

/**
 * "both posted", "all 3 merged", "1 posted, 1 draft": the parts' statuses,
 * in the order they first come.
 * @param {string[]} labels
 */
function statusPhrase(labels) {
  /** @type {Map<string, number>} */
  const counts = new Map();
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
  if (counts.size === 1) {
    const n = labels.length;
    return n === 1 ? labels[0] : n === 2 ? `both ${labels[0]}` : `all ${n} ${labels[0]}`;
  }
  return [...counts].map(([label, n]) => `${n} ${label}`).join(", ");
}

/**
 * The line under a bundle's title, as its parts: "2 parts · #164, #165 ·
 * both posted · next: Build #164". The next step is answering a waiting job,
 * else drafting an idea, else reviewing a split with nothing posted, else the
 * first part (in order) with a step and nothing to wait on ("Post part 2",
 * "Build #164", "Build #164 again", "Review PR #170"), else none. An archived
 * bundle has no next step.
 * @param {Bundle} bundle
 * @param {Job[]} own the bundle's own jobs (those whose ref finds it)
 * @param {Job[]} jobs every job
 * @param {Set<number>} open the open issues
 * @returns {string[]}
 */
export function bundleSummary(bundle, own, jobs, open) {
  const archived = bundle.stage === "archived" || Boolean(bundle.archived);
  const drafting = isDrafting(own);
  const { parts } = bundle;
  const out = [];
  if (!parts.length) out.push(drafting ? "idea · drafting" : "idea, not drafted yet");
  else {
    out.push(`${parts.length} ${parts.length === 1 ? "part" : "parts"}`);
    const issues = parts.filter((p) => p.issue != null).map((p) => `#${p.issue}`);
    if (issues.length) out.push(issues.join(", "));
    out.push(statusPhrase(parts.map((p) => partStatus(p, jobs, drafting).label)));
  }
  if (archived) return out;
  const allJobs = [...own, ...jobs.filter((j) => parts.some((p) => namesPart(j, p)))];
  let next = "";
  if (allJobs.some((j) => j.state === "waiting")) next = "answer its questions";
  else if (drafting) next = "";
  else if (!parts.length) next = bundle.idea ? "Draft" : "";
  else if (reviewing(bundle)) next = "review the split and post it";
  else
    for (const part of parts) {
      const step = partNext(part, bundle, jobs, drafting);
      if (!step || partWaitsOn(part, parts, open).length) continue;
      const name = parts.length > 1 ? `part ${part.part}` : "the draft";
      if (step === "post") next = `Post ${name}`;
      else if (step === "pr") next = `Review PR #${part.pr?.number}`;
      else next = `Build #${part.issue}${part.run ? " again" : ""}`;
      break;
    }
  if (next) out.push(`next: ${next}`);
  return out;
}

/**
 * The stage strip: each stage (STAGES) with how many of the bundle's parts
 * are at it, by their board column (partColumn), merged parts at Merged. A
 * bundle with no parts is one at Ideas, or at Drafting while drafted.
 * @param {Bundle} bundle
 * @param {Job[]} own
 * @param {Job[]} jobs
 * @returns {{ stage: (typeof STAGES)[number], title: string, count: number }[]}
 */
export function stageCounts(bundle, own, jobs) {
  const drafting = isDrafting(own);
  /** @type {Record<string, number>} */
  const counts = Object.fromEntries(STAGES.map((s) => [s, 0]));
  if (!bundle.parts.length) counts[drafting ? "drafting" : "ideas"] = 1;
  for (const part of bundle.parts) counts[partColumn(part, jobs, drafting) ?? "merged"] += 1;
  return STAGES.map((stage) => ({ stage, title: STAGE_TITLES[stage], count: counts[stage] }));
}

/**
 * What "Build all…" approves (BuildAllForm in Work.jsx): the parts to put on
 * the build queue, in part order, each `{ issue, stackOn }`. A part is built
 * when it has an issue, its column (partStatus) is Ready to Build or Building
 * with no build running (posted, or a run that ended with no open PR), and it
 * is not on the build queue (`queue`). Merged parts are skipped. A part with
 * an open PR, a running build or a queued build is not built again but stays
 * a link in the stack: when `stacked`, each part built stacks on the issue of
 * the nearest earlier part that has an issue and is not merged (none for the
 * first such part); unstacked, no part has `stackOn`.
 * @param {Part[]} parts the bundle's parts
 * @param {Job[]} jobs every job
 * @param {import("./board.mjs").QueueEntry[]} queue the build queue (GET /api/queue)
 * @param {boolean} stacked
 * @returns {{ issue: number, stackOn?: number }[]}
 */
export function buildAllPlan(parts, jobs, queue, stacked) {
  const plan = [];
  /** @type {number | null} */
  let below = null;
  for (const part of [...parts].sort((a, b) => a.part - b.part)) {
    if (part.issue == null) continue;
    const { column, label } = partStatus(part, jobs, false);
    if (column === null) continue;
    const queued = queue.some((e) => e.issue === part.issue);
    const buildable =
      (column === "toBuild" || (column === "building" && label !== "building")) && !queued;
    if (buildable)
      plan.push(
        stacked && below != null ? { issue: part.issue, stackOn: below } : { issue: part.issue },
      );
    below = part.issue;
  }
  return plan;
}

/**
 * Whether a bundle shows "Build all…": when more than one of its parts can be
 * built now (buildAllPlan, unstacked), not merely when it has several parts.
 * @param {Part[]} parts
 * @param {Job[]} jobs
 * @param {import("./board.mjs").QueueEntry[]} queue
 */
export const canBuildAll = (parts, jobs, queue) =>
  buildAllPlan(parts, jobs, queue, false).length > 1;

/**
 * A bundle ID shortened for its line: the first 8 characters of a UUID, else
 * the ID as it is.
 * @param {string} id
 */
export const shortId = (id) => (/^[0-9a-f]{8}-/.test(id) ? id.slice(0, 8) : id);

/**
 * What an open part leads with: the one thing to decide or do about it now,
 * as a sentence (`text`), a detail line (`detail`, such as the run's
 * reasons) and the step's kind, which picks its buttons in PartPanel:
 * "pr" (review the open PR on GitHub and merge it there; "Build again…" if it
 * is wrong), "build" (Build… a posted part, or "Build again…" one whose run ended
 * with no open PR), "post" (Post… a draft in Ready to Build with no issue yet; its text is "Posting now." while
 * a post that posts the part runs or waits, postingParts, and PartStep
 * disables Post… then), "wait" (a build waits on
 * another part or issue to merge first), or "none" (building, drafting,
 * merged: nothing to do but wait or look). Null in an archived bundle and
 * while the bundle shows its review screen (which posts the split).
 * @param {Part} part
 * @param {Bundle} bundle
 * @param {Job[]} jobs
 * @param {boolean} drafting
 * @param {string[]} waitsOn partWaitsOn's answer for the part
 * @returns {{ kind: "pr" | "build" | "post" | "wait" | "none", text: string, detail: string } | null}
 */
export function partStep(part, bundle, jobs, drafting, waitsOn) {
  if (bundle.stage === "archived" || bundle.archived) return null;
  const { column, label } = partStatus(part, jobs, drafting);
  const run = part.run;
  const reasons = run ? [...run.reasons, `$${Number(run.cost).toFixed(2)}`].join(" · ") : "";
  const pr = part.pr ? `PR #${part.pr.number}` : "";
  if (column === null) return { kind: "none", text: `Merged in ${pr}.`, detail: "" };
  if (label === "building") return { kind: "none", text: "Building now.", detail: "" };
  if (column === "drafting") return { kind: "none", text: "Drafting now.", detail: "" };
  if (column === "toMerge") {
    const ready = run?.state === "PR_READY";
    return {
      kind: "pr",
      text: ready
        ? `${pr} is ready: review it and merge it on GitHub.`
        : `${pr} is open: review it and merge it on GitHub.`,
      detail: reasons,
    };
  }
  if (column === "building") {
    const text =
      part.pr?.state === "CLOSED"
        ? `${pr} was closed without merging. Build it again to try again.`
        : `The run ended${run ? ` ${run.state}` : ""} with no PR. Build it again to try again.`;
    return { kind: "build", text, detail: reasons };
  }
  if (column === "toBuild" && part.issue == null) {
    if (reviewing(bundle) || !part.file) return null;
    if (postingParts(bundle, jobs).has(part.part))
      return { kind: "post", text: "Posting now.", detail: "" };
    return { kind: "post", text: "The draft is ready to post as an issue.", detail: "" };
  }
  if (column === "toBuild") {
    if (waitsOn.length)
      return {
        kind: "wait",
        text: `Build #${part.issue} once ${waitsOn.join(" and ")} ${waitsOn.length > 1 ? "are" : "is"} merged.`,
        detail: "",
      };
    return { kind: "build", text: `#${part.issue} is posted and ready to build.`, detail: "" };
  }
  return null;
}
