// @ts-check
/**
 * What a bundle's view (Work.jsx's BundleBody) says about the bundle at a
 * glance: its packet's status, what it waits on and its next step, the
 * one-line summary under the title, the stage strip, and which running or
 * waiting jobs it links from the packet and from the summary. Built from the
 * bundle (work.mjs), the job list and the open issues, as the board is
 * (board.mjs), so the packet's status matches its card's column. A bundle has
 * at most one packet (`parts` is a list of zero or one). Pure, so it is
 * tested without a DOM.
 */
import { COLUMN_TITLES, COLUMNS, liveJobs, namesPart, partColumn } from "./board.mjs";

/**
 * @typedef {import("./work.mjs").Bundle} Bundle
 * @typedef {import("./work.mjs").Part} Part
 * @typedef {import("./board.mjs").Job} Job
 * @typedef {import("./board.mjs").DraftBlocker} DraftBlocker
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
 * A packet's running or waiting jobs (liveJobs), those that name it
 * (namesPart), such as a build, post or check of it: PartPanel links each
 * from the packet with a JobPill.
 * @param {Part} part
 * @param {Job[]} jobs
 */
export const partJobs = (part, jobs) => liveJobs(jobs).filter((j) => namesPart(j, part));

/**
 * Whether a post of the packet is running or waiting: PartPanel disables its
 * Post buttons then.
 * @param {Part} part
 * @param {Job[]} jobs
 */
export const isPosting = (part, jobs) => partJobs(part, jobs).some((j) => j.command === "post");

/**
 * The bundle's own running or waiting jobs that name none of its packets: a
 * draft or revise. BundleBody links each from the summary line with a JobPill.
 * @param {Job[]} own the bundle's own jobs (those whose ref finds it)
 * @param {Part[]} parts the bundle's packet, as a list of zero or one
 */
export const bundleJobs = (own, parts) =>
  liveJobs(own).filter((j) => !parts.some((p) => namesPart(j, p)));

/**
 * A packet's status, a short label for its line: "draft" (in Ready to Build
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
 * What a packet waits on, such as ["#164", "draft Faster builds"]: the open
 * issues its Blocked by names, then the sibling drafts not posted yet that it
 * names as `#draft-<key>` (`drafts`, from draftBlockers in board.mjs), each
 * as "draft <title>".
 * @param {Part} part
 * @param {Set<number>} open the open issues
 * @param {DraftBlocker[]} [drafts] the drafts it names that are not posted yet
 * @returns {string[]}
 */
export function partWaitsOn(part, open, drafts = []) {
  return [
    ...(part.blockedBy ?? []).filter((n) => open.has(n)).map((n) => `#${n}`),
    ...drafts.map((d) => `draft ${d.title}`),
  ];
}

/**
 * A packet's next step, its line's button: "post" a draft in Ready to Build
 * with no issue yet (unless it has no file), "build" a posted packet or
 * rebuild one whose run ended with no open PR, "pr" (open its PR) while its
 * PR is open; null while it is drafted or built, once merged, and in an
 * archived bundle.
 * @param {Part} part
 * @param {Bundle} bundle
 * @param {Job[]} jobs
 * @param {boolean} drafting
 * @returns {"post" | "build" | "pr" | null}
 */
export function partNext(part, bundle, jobs, drafting) {
  if (bundle.stage === "archived" || bundle.archived) return null;
  const { column, label } = partStatus(part, jobs, drafting);
  if (column === "toBuild" && part.issue == null) return part.file ? "post" : null;
  if (column === "toBuild") return "build";
  if (column === "building") return label === "building" ? null : "build";
  if (column === "toMerge") return part.pr ? "pr" : null;
  return null;
}

/**
 * The task's status, after its title in the view's heading: "archived" for an
 * archived bundle, its packet's status (partStatus, such as "posted",
 * "building" or "PR open"), or, with no packet, "drafting" while a draft runs
 * or waits, else "idea".
 * @param {Bundle} bundle
 * @param {Job[]} own the bundle's own jobs (those whose ref finds it)
 * @param {Job[]} jobs every job
 * @returns {string}
 */
export function bundleStatus(bundle, own, jobs) {
  if (bundle.stage === "archived" || bundle.archived) return "archived";
  const drafting = isDrafting(own);
  const [part] = bundle.parts;
  if (part) return partStatus(part, jobs, drafting).label;
  return drafting ? "drafting" : "idea";
}

/**
 * The line under a bundle's title: "#164 · next: Build #164". It names the
 * packet's issue once posted, or says "not drafted yet" for a bundle with no
 * packet (left out while it is drafted); the status is in the heading
 * (bundleStatus). The next step is answering a waiting job, else drafting an
 * idea, else the packet's step: "Post the draft" (even while it waits on an
 * issue or a sibling draft not posted yet), or, when it waits on nothing
 * (partWaitsOn, with `drafts`), "Build #164", "Build #164 again" or "Review
 * PR #170"; else none. An archived bundle has no next step.
 * @param {Bundle} bundle
 * @param {Job[]} own the bundle's own jobs (those whose ref finds it)
 * @param {Job[]} jobs every job
 * @param {Set<number>} open the open issues
 * @param {DraftBlocker[]} [drafts] the drafts its packet names that are not posted yet
 * @returns {string[]}
 */
export function bundleSummary(bundle, own, jobs, open, drafts = []) {
  const archived = bundle.stage === "archived" || Boolean(bundle.archived);
  const drafting = isDrafting(own);
  const { parts } = bundle;
  const out = [];
  if (!parts.length) {
    if (!drafting) out.push("not drafted yet");
  } else if (parts[0].issue != null) out.push(`#${parts[0].issue}`);
  if (archived) return out;
  const allJobs = [...own, ...jobs.filter((j) => parts.some((p) => namesPart(j, p)))];
  let next = "";
  if (allJobs.some((j) => j.state === "waiting")) next = "answer its questions";
  else if (drafting) next = "";
  else if (!parts.length) next = bundle.idea ? "Draft" : "";
  else
    for (const part of parts) {
      const step = partNext(part, bundle, jobs, drafting);
      // A draft is posted whatever it waits on; a build waits.
      if (!step || (step !== "post" && partWaitsOn(part, open, drafts).length)) continue;
      if (step === "post") next = "Post the draft";
      else if (step === "pr") next = `Review PR #${part.pr?.number}`;
      else next = `Build #${part.issue}${part.run ? " again" : ""}`;
      break;
    }
  if (next) out.push(`next: ${next}`);
  return out;
}

/**
 * The stage strip: each stage (STAGES), with a count of 1 at the one its
 * packet is at, by its board column (partColumn), a merged one at Merged. A
 * bundle with no packet is at Ideas, or at Drafting while drafted.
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
 * A bundle ID shortened for its line: the first 8 characters of a UUID, else
 * the ID as it is.
 * @param {string} id
 */
export const shortId = (id) => (/^[0-9a-f]{8}-/.test(id) ? id.slice(0, 8) : id);

/**
 * What an open packet leads with: the one thing to decide or do about it
 * now, as a sentence (`text`), a detail line (`detail`, such as the run's
 * reasons) and the step's kind, which picks its buttons in PartPanel:
 * "pr" (review the open PR on GitHub and merge it there; "Build again…" if it
 * is wrong), "build" (Build… a posted packet, or "Build again…" one whose run
 * ended with no open PR), "post" (Post… a draft in Ready to Build with no
 * issue yet; its text is "Posting now." while a post of it runs or waits,
 * isPosting, and PartStep disables Post… then), "wait" (a build waits on an
 * issue or a draft to merge first), or "none" (building, drafting, merged:
 * nothing to do but wait or look). Null in an archived bundle.
 * @param {Part} part
 * @param {Bundle} bundle
 * @param {Job[]} jobs
 * @param {boolean} drafting
 * @param {string[]} waitsOn partWaitsOn's answer for the packet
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
    if (!part.file) return null;
    if (isPosting(part, jobs)) return { kind: "post", text: "Posting now.", detail: "" };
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
