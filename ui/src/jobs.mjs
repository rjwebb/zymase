// @ts-check
/**
 * The sidebar's summary of each job, and the changes between two polls of
 * the job list that are worth a desktop notification. Pure, so it is tested
 * without a DOM.
 */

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
 * that escalated or failed.
 * @param {Job} job
 */
export function failed(job) {
  if (job.state !== "done" || job.stopped) return false;
  return job.exitCode !== 0 || job.terminal === "ESCALATE" || job.terminal === "RETRYABLE_FAILURE";
}

/**
 * The sidebar's line for a job's state and time.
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
 * What all the jobs cost, in USD.
 * @param {Job[]} jobs
 */
export const totalCost = (jobs) => jobs.reduce((sum, j) => sum + (j.cost || 0), 0);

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
