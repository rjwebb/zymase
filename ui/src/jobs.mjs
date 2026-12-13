// @ts-check
/**
 * The Jobs dropdown's summary of each job, and the changes between two polls of
 * the job list that are worth a desktop notification. Pure, so it is tested
 * without a DOM. Also the job view's name, purpose line and model.
 */

import { bundleTitle, namesBundle } from "./board.mjs";

/**
 * A job as GET /api/jobs returns it (the fields used here).
 * @typedef {{
 *   id: string,
 *   command: string,
 *   target: string,
 *   comment?: string,
 *   state: "running" | "waiting" | "done",
 *   exitCode: number | null,
 *   startedAt: number,
 *   endedAt?: number | null,
 *   waitingSince?: number | null,
 *   stopping?: boolean,
 *   stopped?: boolean,
 *   terminal: string | null,
 *   cost: number,
 *   opts?: Record<string, any>,
 *   ref?: string | null,
 *   pending?: import("./answer.mjs").Pending | null,
 * }} Job
 */

/**
 * A length of time, roughly: 12s, 4m, 1h 5m.
 * @param {number} ms
 */
export function duration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
}

/**
 * Whether a job ended badly: a non-zero exit (other than a stop), or a build
 * that escalated or failed (`ESCALATE` or `RETRYABLE_FAILURE`). Such a job has
 * a red edge in the Jobs dropdown, and a red status chip in the job view.
 * @param {Job} job
 */
export function failed(job) {
  if (job.state !== "done" || job.stopped) return false;
  return job.exitCode !== 0 || job.terminal === "ESCALATE" || job.terminal === "RETRYABLE_FAILURE";
}

/**
 * The Jobs dropdown's line for a job's state and time, also the job view's
 * status chip: `waiting for you`, `running 3m`, `exit 0 · took 5m · 2m ago`
 * or `stopped · took 5m · 2m ago`.
 * @param {Job} job
 * @param {number} now
 */
export function jobStatus(job, now) {
  if (job.state === "waiting") return "waiting for you";
  if (job.state === "running")
    return `${job.stopping ? "stopping" : "running"} ${duration(now - job.startedAt)}`;
  const ended = job.endedAt ?? job.startedAt;
  const how = job.stopped ? "stopped" : `exit ${job.exitCode}`;
  return `${how} · took ${duration(ended - job.startedAt)} · ${duration(now - ended)} ago`;
}

/**
 * The Job view header's start time, with the date as well as the time.
 * @param {Pick<Job, "startedAt">} job
 */
export const startedLabel = (job) => `started ${new Date(job.startedAt).toLocaleString()}`;

/**
 * A command as the verb that starts a job's name: Draft, Revise, Check, Post, Build.
 * @param {string} command
 */
export const jobVerb = (command) => command.charAt(0).toUpperCase() + command.slice(1);

/**
 * How a job's part is named: "part 3" in a bundle of two or more parts, else
 * its issue ("#12"); null when there is no part, or a lone part has no issue.
 * @param {import("./work.mjs").Bundle} bundle
 * @param {import("./work.mjs").Part | undefined} part
 */
export function partName(bundle, part) {
  if (!part) return null;
  if (bundle.parts.length >= 2) return `part ${part.part}`;
  return part.issue != null ? `#${part.issue}` : null;
}

/**
 * The job view's heading: "Check part 4", "Build #12", "Draft <bundle title>",
 * or, with no bundle found, the verb and the target's file name or issue.
 * Brainstorm, draft and revise name the whole bundle (namesBundle() in
 * board.mjs); the others the part they name
 * (namesPart() in board.mjs), when one does.
 * @param {Pick<Job, "command" | "target">} job
 * @param {import("./work.mjs").Bundle} [bundle]
 * @param {import("./work.mjs").Part} [part]
 */
export function jobName(job, bundle, part) {
  const verb = jobVerb(job.command);
  if (bundle) {
    if (namesBundle(job)) return `${verb} ${bundleTitle(bundle)}`;
    const name = partName(bundle, part);
    if (name) return `${verb} ${name}`;
  }
  const t = job.target;
  if (/^#?\d+$/.test(t)) return `${verb} #${t.replace("#", "")}`;
  return `${verb} ${t.split("/").pop() || t}`;
}

/**
 * What each command does and what it changes, shown as one muted line under
 * the job view's name; kept in step with the commander descriptions of the
 * subcommands in bin/zymase.mjs.
 */
const PURPOSES = {
  brainstorm:
    "Asks questions about the idea and the code, and replaces the idea file with a more detailed idea; it writes no draft.",
  draft:
    "Reads the issue or idea and the code and writes a draft under .factory/packets/; it doesn't edit the issue.",
  revise: "Rewrites the draft from your comment; it doesn't edit the issue.",
  check: "Lints the draft against this checkout; it changes no files and doesn't edit the issue.",
  post: "Writes the draft to its GitHub issue, or opens new ones.",
  build:
    "Works the issue in its own worktree and branch, runs the station's checks, and with post opens a PR; your checkout is not touched.",
};

/**
 * One line saying what a kind of job does and what it will change.
 * @param {string} command
 */
export const jobPurpose = (command) =>
  /** @type {Record<string, string>} */ (PURPOSES)[command] ?? "";

/**
 * The model a job uses: the one given in its options, else the one the
 * session's system init event reports; null when neither is known (claude's
 * default model, before its session starts, or a job that runs none), which
 * the job view shows as "default model".
 * @param {{ opts?: Record<string, any> }} job
 * @param {any[]} events the job's events
 * @returns {string | null}
 */
export function jobModel(job, events) {
  if (job.opts?.model) return String(job.opts.model);
  const init = events.find(
    (e) => e?.type === "session" && e.event?.type === "system" && e.event.subtype === "init",
  );
  return init?.event.model ?? null;
}

/**
 * What all the jobs cost, in USD.
 * @param {Job[]} jobs
 */
export const totalCost = (jobs) => jobs.reduce((sum, j) => sum + (j.cost || 0), 0);

/**
 * The Jobs dropdown's label: "Jobs", then " (2 waiting)" when any job waits
 * for an answer and " · $1.50" when the jobs cost anything.
 * @param {Job[]} jobs
 */
export function jobsHeading(jobs) {
  const waiting = jobs.filter((j) => j.state === "waiting").length;
  const spent = totalCost(jobs);
  return `Jobs${waiting ? ` (${waiting} waiting)` : ""}${spent > 0 ? ` · $${spent.toFixed(2)}` : ""}`;
}

/**
 * The list with a job put in: in place of the job with the same id, or at the
 * end when there is none. A new list; the one given is left as it was.
 * @param {Job[]} list
 * @param {Job} job
 * @returns {Job[]}
 */
export function withJob(list, job) {
  const at = list.findIndex((j) => j.id === job.id);
  if (at === -1) return [...list, job];
  return list.map((j, i) => (i === at ? job : j));
}

/**
 * The jobs that began waiting for an answer or ended between two polls, for
 * notifications. A job first seen already waiting counts; one first seen
 * already done does not.
 * @param {Job[]} before
 * @param {Job[]} after
 * @returns {{ job: Job, change: "waiting" | "done" }[]}
 */
export function jobChanges(before, after) {
  const was = new Map(before.map((j) => [j.id, j.state]));
  /** @type {{ job: Job, change: "waiting" | "done" }[]} */
  const out = [];
  for (const job of after) {
    const prev = was.get(job.id);
    if (prev === job.state) continue;
    if (job.state === "waiting") out.push({ job, change: "waiting" });
    else if (job.state === "done" && prev !== undefined) out.push({ job, change: "done" });
  }
  return out;
}

/**
 * A notification's title and body for a change.
 * @param {{ job: Job, change: "waiting" | "done" }} c
 * @param {string} label the job's command line, short
 */
export function notice({ job, change }, label) {
  if (change === "waiting") return { title: "zymase: a question for you", body: label };
  const how = job.stopped
    ? "stopped"
    : job.terminal
      ? job.terminal
      : job.exitCode === 0
        ? "done"
        : `failed (exit ${job.exitCode})`;
  return { title: `zymase: ${how}`, body: label };
}
