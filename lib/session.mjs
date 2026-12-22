// @ts-check
/**
 * One headless Claude Code turn (`runSession`) for `zymase build`
 * (lib/build.mjs) and for `zymase draft` and `revise`
 * (lib/packet-command.mjs), which with `--runner codex` run a Codex turn
 * instead (runCodexSession() in lib/codex.mjs). Both runners share the child
 * process handling here (`runChild`), and all sessions start with the same
 * reduced environment (`sessionEnv`).
 *
 * `runSession` runs `claude` with the given arguments in `cwd`, appends
 * every stream-json event to `log` and passes it to `onEvent`, prints one line
 * per tool call and the child's stderr through `err`, and resolves with the
 * final `result` event, or null when there was none. A turn given `onPartial`
 * sends the `stream_event` events there instead (`runSession`).
 */
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { ExitError, STOPPED_EXIT } from "./io.mjs";

const SESSION_ENV_NAMES = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TERM",
  "TMPDIR",
  "LANG",
]);

/**
 * The environment a session's `claude` or `codex` starts with: only the variables on a
 * strict allow list (`PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `TERM`,
 * `TMPDIR`, `LANG`, every `LC_*` and every `XDG_*`). Every Bash command the
 * session runs inherits it, so the operator's tokens, every `ANTHROPIC_*` and
 * `CLAUDE_*` variable, the proxy variables and `NODE_EXTRA_CA_CERTS` are left
 * out. The session logs in with the operator's stored Claude Code or Codex
 * login, which `HOME` and `USER` find. `XDG_*` is kept so pnpm in the session uses the cache
 * directory the station opens in the sandbox. Unset variables are left out.
 *
 * @param {Record<string, string | undefined>} env
 * @returns {Record<string, string>}
 */
export function sessionEnv(env) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (SESSION_ENV_NAMES.has(name) || name.startsWith("LC_") || name.startsWith("XDG_"))
      out[name] = value;
  }
  return out;
}

/**
 * The cost of a run of session turns. `total_cost_usd` on a `result` event is
 * its session's running total, which carries on across `--resume`, not that
 * turn's cost; so a session's cost is its latest total, and a run's is the sum
 * of those over its distinct `session_id`s. `add(event)` keeps the latest
 * total of a `result` event with a numeric `total_cost_usd` (results with no
 * `session_id` share one key) and ignores anything else. `total()` is the sum
 * over the sessions seen of their latest total less `base.get(id) ?? 0`, what
 * was already counted elsewhere (a revise passes the total of the draft
 * session it resumes, so it counts only what it adds).
 * @param {Map<string, number>} [base]
 */
export function sessionCosts(base = new Map()) {
  /** Each session's latest total, by session ID ("" for results with none). @type {Map<string, number>} */
  const latest = new Map();
  return {
    /** @param {any} event */
    add(event) {
      if (event?.type !== "result" || typeof event.total_cost_usd !== "number") return;
      latest.set(
        typeof event.session_id === "string" ? event.session_id : "",
        event.total_cost_usd,
      );
    },
    total() {
      let sum = 0;
      for (const [id, cost] of latest) sum += cost - (base.get(id) ?? 0);
      return sum;
    },
  };
}

/**
 * Runs a session's program, `command` found on PATH, in `cwd` with the reduced
 * environment (`sessionEnv`), and resolves when it has ended, whatever its
 * exit code. Each line of its stdout goes to `onLine`, with a function that
 * stops the program, and each line of its stderr to `err`. `input` is written
 * to its stdin, which is then closed; without it stdin is empty.
 *
 * The program is stopped with SIGTERM, then SIGKILL ten seconds later: by
 * `onLine`, after `timeoutMs` (the promise still resolves), and when `signal`
 * is aborted, which rejects with ExitError(STOPPED_EXIT), as a signal already
 * aborted does before anything starts. When it cannot be started, the error
 * goes through `err` and the promise rejects with ExitError(1).
 * @param {{ command: string, args: string[], input?: string, cwd: string, timeoutMs?: number, err: (text: string) => void, signal?: AbortSignal, onLine: (line: string, stop: () => void) => void }} run
 * @returns {Promise<void>}
 */
export function runChild({ command, args, input, cwd, timeoutMs, err, signal, onLine }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ExitError(STOPPED_EXIT));
      return;
    }
    const child = spawn(command, args, {
      cwd,
      env: sessionEnv(process.env),
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    });
    /** @type {NodeJS.Timeout[]} */
    const timers = [];
    const kill = () => {
      child.kill("SIGTERM");
      timers.push(setTimeout(() => child.kill("SIGKILL"), 10_000));
    };
    if (timeoutMs)
      timers.push(
        setTimeout(() => {
          err(`the session ran past ${Math.round(timeoutMs / 60000)} minutes; stopping it`);
          kill();
        }, timeoutMs),
      );
    let stopped = false;
    const stop = () => {
      stopped = true;
      err("stopping the session");
      kill();
    };
    signal?.addEventListener("abort", stop, { once: true });
    let failed = false;
    child.on("error", (e) => {
      failed = true;
      signal?.removeEventListener("abort", stop);
      for (const t of timers) clearTimeout(t);
      err(`could not start ${command}: ${e.message}`);
      reject(new ExitError(1));
    });
    if (input !== undefined) {
      // A program that ends before it has read its input (EPIPE) says why itself.
      child.stdin?.on("error", () => {});
      child.stdin?.end(input);
    }
    /**
     * Passes a stream on line by line; returns a function giving the text after its last newline.
     * @param {import("node:stream").Readable | null} stream
     * @param {(line: string) => void} each
     */
    const byLine = (stream, each) => {
      let buffer = "";
      stream?.setEncoding("utf8");
      stream?.on("data", (chunk) => {
        buffer += chunk;
        for (let nl = buffer.indexOf("\n"); nl >= 0; nl = buffer.indexOf("\n")) {
          each(buffer.slice(0, nl));
          buffer = buffer.slice(nl + 1);
        }
      });
      return () => buffer;
    };
    const outRest = byLine(child.stdout, (line) => onLine(line, kill));
    const errRest = byLine(child.stderr, err);
    child.on("close", () => {
      signal?.removeEventListener("abort", stop);
      for (const t of timers) clearTimeout(t);
      if (failed) return;
      onLine(outRest(), () => {});
      if (errRest()) err(errRest());
      if (stopped) reject(new ExitError(STOPPED_EXIT));
      else resolve();
    });
  });
}

/**
 * Prints one line per tool call in a stream-json event through `err`: the
 * tool's name, then its command, file or pattern.
 * @param {any} event
 * @param {(text: string) => void} err
 */
export function printToolCalls(event, err) {
  for (const block of event.message?.content ?? []) {
    if (block.type === "tool_use")
      err(
        `  ${block.name} ${block.input?.command ?? block.input?.file_path ?? block.input?.pattern ?? ""}`.slice(
          0,
          200,
        ),
      );
  }
}

/**
 * With `timeoutMs`, a turn still running after that long is stopped (SIGTERM,
 * then SIGKILL ten seconds later), and resolves with whatever result event it
 * had written, usually none. When `claude` cannot be started, the error goes
 * through `err` and the promise rejects with an ExitError(1) (lib/io.mjs),
 * which the command turns into its exit code. When `signal` is aborted the
 * turn is stopped the same way and the promise rejects with an
 * ExitError(STOPPED_EXIT), as it does at once for a signal already aborted.
 *
 * In print mode `claude` does not exit while a background task it started is
 * still running, even after the turn has written its result. A subagent may
 * still change the claim, so the turn waits for those; but once a result is
 * in and only background Bash commands (such as a `sleep` the session meant
 * as a heartbeat) are left, the turn waits `settleMs` (one minute) for more
 * output and then stops `claude` and resolves with that result.
 *
 * A session may give its claim (a `StructuredOutput` tool call of the main
 * session, an event with no `parent_tool_use_id`) while a subagent it started
 * (a `local_agent` task) is still running, for example when `claude` tells it
 * to answer as it waits. It then tends to keep that claim after the subagent
 * reports. The turn then resolves with a copy of the result that also has
 * `claimedBeforeAgents: true` (the event passed to `onEvent` is not changed),
 * so `zymase build` can resume the session once (lib/build.mjs). A claim given
 * after every subagent reported, or while only background Bash commands run,
 * does not set it. `zymase draft` and `revise` ignore it.
 *
 * With `onPartial`, each `stream_event` event (what `claude` writes with
 * --include-partial-messages: a piece of a message still being written) goes
 * only there: it is not in the log, not passed to `onEvent` and prints
 * nothing, so the log is the same as without the flag. Without `onPartial`
 * such an event is handled like any other.
 * @param {{ args: string[], prompt: string, cwd: string, log: string, resumeId?: string, timeoutMs?: number, settleMs?: number, onEvent?: (event: any) => void, onPartial?: (event: any) => void, err?: (text: string) => void, signal?: AbortSignal }} turn
 * @returns {Promise<any>}
 */
export function runSession({
  args,
  prompt,
  cwd,
  log,
  resumeId,
  timeoutMs,
  settleMs = 60_000,
  onEvent = () => {},
  onPartial,
  err = (text) => console.error(text),
  signal,
}) {
  const cli = [...args, ...(resumeId ? ["--resume", resumeId] : []), prompt];
  /** @type {any} */
  let result = null;
  /** Background tasks still running: task id to task type. @type {Map<string, string>} */
  const tasks = new Map();
  /** @type {NodeJS.Timeout | undefined} */
  let settle;
  /** Whether the main session gave its claim while a subagent it started was still running. */
  let claimedEarly = false;
  const track = (/** @type {any} */ event, /** @type {() => void} */ stop) => {
    if (event.type === "system" && event.subtype === "task_started")
      tasks.set(event.task_id, event.task_type ?? "");
    else if (event.type === "system" && event.subtype === "task_notification")
      tasks.delete(event.task_id);
    else if (
      event.type === "system" &&
      event.subtype === "task_updated" &&
      ["completed", "failed", "killed", "stopped"].includes(event.patch?.status)
    )
      tasks.delete(event.task_id);
    if (
      !event.parent_tool_use_id &&
      [...tasks.values()].includes("local_agent") &&
      (event.message?.content ?? []).some(
        (block) => block.type === "tool_use" && block.name === "StructuredOutput",
      )
    )
      claimedEarly = true;
    clearTimeout(settle);
    settle = undefined;
    if (
      result &&
      !signal?.aborted &&
      tasks.size > 0 &&
      [...tasks.values()].every((type) => type === "local_bash")
    )
      settle = setTimeout(() => {
        err("the session gave its result and is only waiting on background commands; stopping it");
        stop();
      }, settleMs);
  };
  const handle = (/** @type {string} */ line, /** @type {() => void} */ stop) => {
    if (!line.trim()) return;
    /** @type {any} */
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      // a partial or non-JSON line; it goes in the log
    }
    if (onPartial && event?.type === "stream_event") {
      onPartial(event);
      return;
    }
    appendFileSync(log, `${line}\n`);
    if (!event) return;
    try {
      if (event.type === "result") result = event;
      track(event, stop);
      onEvent(event);
      printToolCalls(event, err);
    } catch {
      // an event of an unexpected shape; it is in the log
    }
  };
  return runChild({ command: "claude", args: cli, cwd, timeoutMs, err, signal, onLine: handle })
    .finally(() => clearTimeout(settle))
    .then(() => (claimedEarly && result ? { ...result, claimedBeforeAgents: true } : result));
}
