// @ts-check
/**
 * The jobs `zymase ui` runs (lib/ui-server.mjs): each one a `brainstorm`,
 * `draft`, `revise`, `check`, `post` or `build`, run in this process by
 * packetCommand() or build() with a job I/O object (lib/io.mjs) that records
 * what the command prints, the session's stream-json events, its questions and
 * its exit code as the job's events:
 *
 *   { type: "out" | "err", text }        a line the command printed
 *   { type: "session", event }           a stream-json event from a session turn
 *   { type: "questions", questions }     brainstorm's, draft's or revise's questions; the job waits
 *   { type: "confirm", question, fallback }  a yes-or-no question; the job waits
 *   { type: "answered", answers | confirm }  the answers posted, and the job runs on;
 *                                        with `ended: true` when the owner ended the
 *                                        conversation with them (answer())
 *   { type: "exit", code }               the command's exit code; always the last event
 *
 * When each event was recorded (Date.now()) is in `job.times`, at the event's
 * index; the event objects themselves stay as above.
 *
 * A job is "running", "waiting" (for answers) or "done". Stopping a job aborts
 * its I/O's signal (lib/io.mjs), which kills its running session or check and
 * ends the command with exit code 130; a question it is waiting on is
 * answered with the stop. The registry is kept
 * in memory only: it starts empty and goes when the server stops (Ctrl-C,
 * which ends the jobs running in this process, or a `--watch` restart),
 * while drafts and runs stay on disk as usual. The commands run with the
 * same arguments, options (validateJob() checks them as bin/zymase.mjs does),
 * output and exit codes as at the terminal. It refuses
 * a job that would write the same files as a running one: a draft or revise
 * of the same draft (issue number, description slug, idea file's name, or a
 * revise's draft file name or key), a brainstorm of the same idea, a draft
 * of an idea file that a running brainstorm is about to overwrite (or the
 * other way round), or a build of the same issue.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { build } from "./build.mjs";
import { bundleForIssue, bundleOf } from "./bundle.mjs";
import { shellQuote } from "./factory.mjs";
import { ExitError, STOPPED_EXIT } from "./io.mjs";
import { draftKey, partList, readDraft } from "./packet.mjs";
import { packetCommand } from "./packet-command.mjs";

/** The subcommands a job can run, and the options each takes, with their kinds. */
const OPTIONS = /** @type {const} */ ({
  brainstorm: { model: "model", effort: "effort", budget: "budget", ask: "bool" },
  draft: {
    model: "model",
    effort: "effort",
    budget: "budget",
    force: "bool",
    ask: "bool",
    post: "bool",
  },
  revise: { model: "model", effort: "effort", budget: "budget", ask: "bool", post: "bool" },
  check: {},
  post: { yes: "bool", parts: "parts" },
  build: {
    post: "bool",
    force: "bool",
    model: "model",
    effort: "effort",
    budget: "budget",
    repairs: "repairs",
    stackOn: "issue",
  },
});
/** The effort levels bin/zymase.mjs's --effort takes, the claude CLI's. */
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
/**
 * The defaults bin/zymase.mjs gives the same options. Draft's and revise's
 * post is off, as at the terminal; the web app sends post: true itself.
 */
const DEFAULTS = {
  brainstorm: { budget: "10", ask: true },
  draft: { budget: "10", ask: true },
  revise: { budget: "10", ask: true },
  check: {},
  post: {},
  build: { budget: "5", repairs: 1 },
};

/** The terminal states a build prints at the start of its summary line. */
const TERMINAL = /^\s*(PR_READY|NO_OP|ESCALATE|RETRYABLE_FAILURE): /;

/**
 * @typedef {{ command: "brainstorm" | "draft" | "revise" | "check" | "post" | "build", target: string, comment: string, opts: Record<string, any> }} JobSpec
 * @typedef {JobSpec & {
 *   id: string,
 *   state: "running" | "waiting" | "done",
 *   exitCode: number | null,
 *   startedAt: number,
 *   waitingSince: number | null,
 *   endedAt: number | null,
 *   stopping: boolean,
 *   controller: AbortController,
 *   events: any[],
 *   times: number[],
 *   keys: string[],
 *   terminal: string | null,
 *   cost: number,
 *   pending: null | { kind: "questions", questions: string[], resolve: (a: import("./io.mjs").Answers) => void, reject: (e: Error) => void } | { kind: "confirm", question: string, fallback: boolean, resolve: (b: boolean) => void, reject: (e: Error) => void },
 *   waiters: Set<() => void>,
 * }} Job
 * @typedef {(job: Job, io: import("./io.mjs").Io) => Promise<number>} Runner
 */

/**
 * Checks a job request as bin/zymase.mjs checks a command line, and fills in
 * the option defaults. A draft file for `check`, `post` or `revise`, and an
 * idea file (`.factory/ideas/<key>.md`) for `draft` or `brainstorm`, is
 * resolved from `repoRoot`; revise's issue number or draft key is passed on as
 * written. `brainstorm` takes an idea file directly in .factory/ideas/ or a
 * description, not an issue number, as bin/zymase.mjs does.
 * @param {any} input `{ command, target, comment?, opts? }`
 * @param {string} repoRoot
 * @returns {{ spec: JobSpec } | { error: string }}
 */
export function validateJob(input, repoRoot) {
  if (!input || typeof input !== "object") return { error: "the request is not a JSON object" };
  const { command, target, comment, opts = {} } = input;
  if (!Object.hasOwn(OPTIONS, command))
    return { error: `unknown command ${JSON.stringify(command)}` };
  if (typeof target !== "string" || !target.trim()) return { error: "the target is empty" };
  if (!opts || typeof opts !== "object" || Array.isArray(opts))
    return { error: "opts is not an object" };
  const t = target.trim();
  const isIssue = /^#?\d+$/.test(t);
  /** @type {JobSpec} */
  const spec = { command, target: t, comment: "", opts: {} };
  if (command === "revise") {
    // An issue number, a draft file or a draft's key, as bin/zymase.mjs takes them.
    if (t.endsWith(".md")) spec.target = path.resolve(repoRoot, t);
    else if (!isIssue && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(t))
      return { error: "Not an issue number, draft file or draft key." };
    if (typeof comment !== "string" || !comment.trim()) return { error: "The comment is empty." };
    spec.comment = comment.trim();
  }
  if (command === "build") {
    if (!/^\d+$/.test(t) || !Number(t)) return { error: "Not an issue number." };
  }
  if (command === "brainstorm") {
    if (isIssue)
      return { error: "brainstorm takes an idea file or a description, not an issue number." };
    if (t.endsWith(".md")) {
      const resolved = path.resolve(repoRoot, t);
      if (path.dirname(resolved) !== path.join(repoRoot, ".factory", "ideas"))
        return { error: "Not an idea file in .factory/ideas/." };
      spec.target = resolved;
    }
  }
  if ((command === "check" && !isIssue) || command === "post")
    spec.target = path.resolve(repoRoot, t);
  if (command === "draft" && !isIssue && t.endsWith(".md")) {
    const resolved = path.resolve(repoRoot, t);
    if (path.dirname(resolved) === path.join(repoRoot, ".factory", "ideas")) spec.target = resolved;
  }

  /** @type {Record<string, any>} */
  const out = { ...DEFAULTS[command] };
  const kinds = /** @type {Record<string, string>} */ (OPTIONS[command]);
  for (const [name, value] of Object.entries(opts)) {
    const kind = kinds[name];
    if (!kind) return { error: `${command} has no option ${JSON.stringify(name)}` };
    if (value === undefined || value === null) continue;
    if (kind === "bool") {
      if (typeof value !== "boolean") return { error: `${name} is not true or false` };
      out[name] = value;
    } else if (kind === "model") {
      if (typeof value !== "string") return { error: "the model is not a string" };
      if (value.trim()) out[name] = value.trim();
    } else if (kind === "effort") {
      // The claude CLI's levels, as --effort takes them; "" is claude's default.
      if (value === "") continue;
      if (typeof value !== "string" || !EFFORTS.includes(value))
        return { error: "Not an effort level: low, medium, high, xhigh or max." };
      out[name] = value;
    } else if (kind === "budget") {
      const text = String(value);
      if (
        (typeof value !== "string" && typeof value !== "number") ||
        !text.trim() ||
        !Number.isFinite(Number(text))
      )
        return { error: "Not a number of USD." };
      out[name] = text.trim();
    } else if (kind === "repairs") {
      const text = String(value);
      if ((typeof value !== "string" && typeof value !== "number") || !/^\d+$/.test(text))
        return { error: "Not a whole number." };
      out[name] = Number(text);
    } else if (kind === "issue") {
      // Another issue's number, as build's --stack-on takes it: a whole number above 0.
      const text = String(value);
      if ((typeof value !== "string" && typeof value !== "number") || !/^\d+$/.test(text))
        return { error: "Not an issue number." };
      if (!Number(text)) return { error: "Not an issue number." };
      if (command === "build" && Number(text) === Number(t))
        return { error: `${name} cannot be the issue being built (#${Number(t)})` };
      out[name] = Number(text);
    } else if (kind === "parts") {
      // The parts of a split to post, as `--parts` takes them; empty posts every part.
      if (typeof value !== "string" || (value.trim() && !partList(value)))
        return { error: "Not a list of part numbers, such as 1,3." };
      if (value.trim()) out[name] = value.trim();
    }
  }
  spec.opts = out;
  return { spec };
}

/**
 * The idea file a brainstorm writes, or a draft of an idea file reads, as
 * `idea:<key>`: the file's name, or for a brainstorm of a description the
 * name it writes it under (draftKey(), lib/packet.mjs). Null for every other job.
 * @param {JobSpec} spec
 */
function ideaKey(spec) {
  const isIdeaFile =
    spec.target.endsWith(".md") && path.basename(path.dirname(spec.target)) === "ideas";
  if (spec.command === "brainstorm")
    return `idea:${isIdeaFile ? path.basename(spec.target, ".md") : draftKey(spec.target)}`;
  if (spec.command === "draft" && isIdeaFile) return `idea:${path.basename(spec.target, ".md")}`;
  return null;
}

/**
 * The files a job writes, as a key two running jobs must not share: the
 * idea's key for brainstorm (ideaKey()), the draft's key for draft and
 * revise, the issue for build, none otherwise.
 * @param {JobSpec} spec
 */
export function clashKey(spec) {
  if (spec.command === "build") return `build:${Number(spec.target)}`;
  if (spec.command === "brainstorm") return ideaKey(spec);
  if (spec.command !== "draft" && spec.command !== "revise") return null;
  if (/^#?\d+$/.test(spec.target)) return `draft:${Number(spec.target.replace("#", ""))}`;
  // An idea file's draft is named after the file, and a draft file is its own name.
  const dir = path.basename(path.dirname(spec.target));
  if ((dir === "ideas" || dir === "packets") && spec.target.endsWith(".md")) {
    const key = path.basename(spec.target, ".md");
    return `draft:${/^\d+$/.test(key) ? Number(key) : key}`;
  }
  // The slug packetCommand() names a description's draft with.
  const slug = spec.target
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .split("-")
    .slice(0, 6)
    .join("-");
  return `draft:${slug}`;
}

/** @type {Runner} */
async function commandRunner(job, io) {
  if (job.command === "build") return build(Number(job.target), /** @type {any} */ (job.opts), io);
  return packetCommand(
    { command: job.command, target: job.target, comment: job.comment, opts: job.opts },
    io,
  );
}

/**
 * The bundle ID of the draft or idea a job works on, or of the bundle whose
 * record holds its issue; null when it has none or `repoRoot` is not given.
 * @param {JobSpec} spec
 * @param {string} [repoRoot]
 * @returns {string | null}
 */
function bundleIdOf(spec, repoRoot) {
  if (!repoRoot) return null;
  const t = spec.target;
  if (/^#?\d+$/.test(t)) return bundleForIssue(repoRoot, Number(t.replace("#", "")));
  const file = path.isAbsolute(t)
    ? t
    : spec.command === "revise"
      ? path.join(repoRoot, ".factory", "packets", `${t}.md`)
      : null;
  if (!file?.endsWith(".md") || !existsSync(file)) return null;
  try {
    const text = readFileSync(file, "utf8");
    return path.basename(path.dirname(file)) === "ideas" ? bundleOf(text) : readDraft(text).bundle;
  } catch {
    return null;
  }
}

/**
 * What the Bundles screen finds a job's bundle by: the bundle ID when the
 * job's draft or idea has one (with `repoRoot`), else the draft's key for
 * draft and revise, the idea's key for brainstorm, the issue number for build and for check of an issue, or
 * the draft file's name for check and post.
 * @param {JobSpec} spec
 * @param {string} [repoRoot]
 */
export function workRef(spec, repoRoot) {
  const id = bundleIdOf(spec, repoRoot);
  if (id) return id;
  if (spec.command === "build") return String(Number(spec.target));
  if (spec.command === "draft" || spec.command === "revise")
    return /** @type {string} */ (clashKey(spec)).replace(/^draft:/, "");
  if (spec.command === "brainstorm")
    return /** @type {string} */ (ideaKey(spec)).replace(/^idea:/, "");
  if (/^#?\d+$/.test(spec.target)) return String(Number(spec.target.replace("#", "")));
  return path.basename(spec.target);
}

/** The CLI's flag for each option a job takes, and the defaults the CLI leaves unsaid. */
const FLAGS = {
  model: "--model",
  effort: "--effort",
  budget: "--budget",
  force: "--force",
  yes: "--yes",
  parts: "--parts",
  post: "--post",
  repairs: "--repairs",
  stackOn: "--stack-on",
};

/**
 * The command line that runs `spec` at a terminal in `repoRoot`, its file
 * targets relative to it and its options as flags, leaving out defaults.
 * @param {JobSpec} spec
 * @param {string} [repoRoot]
 */
export function commandLine(spec, repoRoot) {
  const target =
    repoRoot && path.isAbsolute(spec.target) ? path.relative(repoRoot, spec.target) : spec.target;
  const words = ["pnpm", "exec", "zymase", spec.command, target];
  if (spec.command === "revise") words.push(spec.comment);
  /** @type {Record<string, any>} */
  const defaults = DEFAULTS[spec.command];
  for (const [name, value] of Object.entries(spec.opts)) {
    if (value === defaults[name] || value === undefined || value === "") continue;
    if (name === "ask") {
      if (value === false) words.push("--no-ask");
    } else if (value === true) words.push(FLAGS[/** @type {keyof typeof FLAGS} */ (name)]);
    else if (value !== false)
      words.push(FLAGS[/** @type {keyof typeof FLAGS} */ (name)], String(value));
  }
  return words.map((w, i) => (i > 0 && !/^[\w./#@:=,-]+$/.test(w) ? shellQuote(w) : w)).join(" ");
}

/**
 * A job as the API shows it: everything but its events and internals, with
 * its work reference and the command line that runs it at a terminal.
 * @param {Job} job
 * @param {string} [repoRoot]
 */
export function jobView(job, repoRoot) {
  const pending = job.pending
    ? job.pending.kind === "questions"
      ? { kind: "questions", questions: job.pending.questions }
      : { kind: "confirm", question: job.pending.question, fallback: job.pending.fallback }
    : null;
  return {
    id: job.id,
    command: job.command,
    target: job.target,
    comment: job.comment,
    opts: job.opts,
    state: job.state,
    exitCode: job.exitCode,
    startedAt: job.startedAt,
    waitingSince: job.waitingSince,
    endedAt: job.endedAt,
    stopping: job.stopping,
    stopped: job.stopping && job.state === "done",
    ref: workRef(job, repoRoot),
    commandLine: commandLine(job, repoRoot),
    terminal: job.terminal,
    cost: job.cost,
    pending,
    eventCount: job.events.length,
  };
}

/**
 * The registry of jobs. `runner` runs a job's command with its I/O object
 * and resolves with the exit code; the default is packetCommand() or build().
 * @param {{ runner?: Runner }} [options]
 */
export function createJobs({ runner = commandRunner } = {}) {
  /** @type {Map<string, Job>} */
  const jobs = new Map();
  let next = 1;

  /**
   * @param {Job} job
   * @param {any} event
   */
  function record(job, event) {
    job.events.push(event);
    job.times.push(Date.now());
    if (event.type === "out" && job.command === "build") {
      const found = TERMINAL.exec(event.text);
      if (found) job.terminal = found[1];
    }
    if (event.type === "session" && event.event?.type === "result")
      job.cost += Number(event.event.total_cost_usd) || 0;
    const waiters = [...job.waiters];
    job.waiters.clear();
    for (const w of waiters) w();
  }

  /**
   * The I/O a job's command runs with, carrying the job's ID as `job`, so
   * the command records its actions in the action log as the UI's.
   * @param {Job} job
   * @returns {import("./io.mjs").Io}
   */
  function jobIo(job) {
    return {
      job: job.id,
      out: (text) => record(job, { type: "out", text: String(text) }),
      err: (text) => record(job, { type: "err", text: String(text) }),
      ask: (questions) =>
        new Promise((resolve, reject) => {
          job.pending = { kind: "questions", questions: [...questions], resolve, reject };
          job.state = "waiting";
          job.waitingSince = Date.now();
          record(job, { type: "questions", questions: [...questions] });
        }),
      confirm: (question, fallback) =>
        new Promise((resolve, reject) => {
          job.pending = { kind: "confirm", question, fallback, resolve, reject };
          job.state = "waiting";
          job.waitingSince = Date.now();
          record(job, { type: "confirm", question, fallback });
        }),
      interactive: job.opts.ask !== false,
      onEvent: (event) => record(job, { type: "session", event }),
      signal: job.controller.signal,
    };
  }

  return {
    /** Every job, oldest first. */
    list: () => [...jobs.values()],
    /**
     * Removes the jobs that have ended, and returns how many there were.
     * @returns {number}
     */
    clear() {
      let n = 0;
      for (const [id, job] of jobs)
        if (job.state === "done") {
          jobs.delete(id);
          n++;
        }
      return n;
    },
    /** @param {string} id */
    get: (id) => jobs.get(id),
    /**
     * Starts a job, or returns the running job it would clash with: one that
     * shares its clashKey() or its ideaKey(), so a draft of an idea file and
     * a brainstorm of it clash.
     * @param {JobSpec} spec
     * @returns {{ job: Job } | { clash: Job }}
     */
    start(spec) {
      /** @type {string[]} */
      const keys = [];
      for (const k of [clashKey(spec), ideaKey(spec)]) if (k && !keys.includes(k)) keys.push(k);
      const clash = [...jobs.values()].find(
        (j) => j.state !== "done" && j.keys.some((k) => keys.includes(k)),
      );
      if (clash) return { clash };
      /** @type {Job} */
      const job = {
        ...spec,
        id: String(next++),
        state: "running",
        exitCode: null,
        startedAt: Date.now(),
        waitingSince: null,
        endedAt: null,
        stopping: false,
        controller: new AbortController(),
        events: [],
        times: [],
        keys,
        terminal: null,
        cost: 0,
        pending: null,
        waiters: new Set(),
      };
      jobs.set(job.id, job);
      const finish = (/** @type {number} */ code) => {
        job.pending = null;
        job.waitingSince = null;
        job.state = "done";
        job.exitCode = code;
        job.endedAt = Date.now();
        record(job, { type: "exit", code });
      };
      // Started on the next tick, so the caller has the job before its first event.
      setImmediate(() => {
        // A job stopped before it began never runs.
        if (job.controller.signal.aborted) {
          finish(STOPPED_EXIT);
          return;
        }
        runner(job, jobIo(job)).then(
          (code) => finish(typeof code === "number" ? code : 0),
          (e) => {
            record(job, {
              type: "err",
              text: e instanceof Error ? (e.stack ?? e.message) : String(e),
            });
            finish(1);
          },
        );
      });
      return { job };
    },
    /**
     * Answers a waiting job's questions (`{ answers: string[], end?: boolean }`,
     * an empty or missing answer keeping the draft's guess, or skipping the
     * question for brainstorm) or its yes-or-no question (`{ confirm: boolean }`,
     * null taking the default). With `end: true` the answers `ask()` resolves
     * with carry `ended: true`, as the terminal's do at Ctrl-D (lib/io.mjs):
     * brainstorm then writes the final idea and asks no more.
     * @param {string} id
     * @param {any} body
     * @returns {{ status: 200 | 400 | 404 | 409, error?: string }}
     */
    answer(id, body) {
      const job = jobs.get(id);
      if (!job) return { status: 404, error: "no such job" };
      const pending = job.pending;
      if (job.state !== "waiting" || !pending)
        return { status: 409, error: "the job is not waiting for an answer" };
      if (pending.kind === "questions") {
        const answers = body?.answers;
        if (!Array.isArray(answers) || answers.some((a) => a != null && typeof a !== "string"))
          return { status: 400, error: "answers is not a list of strings" };
        const end = body?.end;
        if (end != null && typeof end !== "boolean")
          return { status: 400, error: "end is not true or false" };
        /** @type {import("./io.mjs").Answers} */
        const pairs = pending.questions.map((q, i) => ({ q, a: (answers[i] ?? "").trim() }));
        if (end) pairs.ended = true;
        job.pending = null;
        job.state = "running";
        job.waitingSince = null;
        record(job, { type: "answered", answers: pairs, ...(end ? { ended: true } : {}) });
        pending.resolve(pairs);
      } else {
        const value = body?.confirm;
        if (value != null && typeof value !== "boolean")
          return { status: 400, error: "confirm is not true or false" };
        const yes = value ?? pending.fallback;
        job.pending = null;
        job.state = "running";
        job.waitingSince = null;
        record(job, { type: "answered", confirm: yes });
        pending.resolve(yes);
      }
      return { status: 200 };
    },
    /**
     * Stops a running or waiting job: aborts its signal, and answers a
     * question it waits on with the stop. Stopping a job already stopping
     * does nothing more.
     * @param {string} id
     * @returns {{ status: 200 | 404 | 409, error?: string }}
     */
    stop(id) {
      const job = jobs.get(id);
      if (!job) return { status: 404, error: "no such job" };
      if (job.state === "done") return { status: 409, error: "the job has ended" };
      if (job.stopping) return { status: 200 };
      job.stopping = true;
      record(job, { type: "err", text: "stopping the job" });
      job.controller.abort();
      const pending = job.pending;
      if (pending) {
        job.pending = null;
        job.state = "running";
        job.waitingSince = null;
        record(job, { type: "answered", stopped: true });
        pending.reject(new ExitError(STOPPED_EXIT));
      }
      return { status: 200 };
    },
    /**
     * Resolves when the job records its next event.
     * @param {Job} job
     * @returns {Promise<void>}
     */
    nextEvent(job) {
      return new Promise((resolve) => job.waiters.add(resolve));
    },
  };
}
