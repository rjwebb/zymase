// @ts-check
/**
 * One headless Claude Code turn for the factory's stations (scripts/factory.mjs,
 * scripts/packet.mjs): runs `claude` with the given arguments in `cwd`, appends
 * every stream-json event to `log` and passes it to `onEvent`, prints one line
 * per tool call and the child's stderr through `err`, and resolves with the
 * final `result` event, or null when there was none.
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

/** How long a session may keep running after its first `result` event before it is stopped. */
const RESULT_GRACE_MS = 10_000;

/**
 * The environment a session's `claude` starts with: only the variables on a
 * strict allow list (`PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `TERM`,
 * `TMPDIR`, `LANG`, every `LC_*` and every `XDG_*`). Every Bash command the
 * session runs inherits it, so the operator's tokens, every `ANTHROPIC_*` and
 * `CLAUDE_*` variable, the proxy variables and `NODE_EXTRA_CA_CERTS` are left
 * out. The session logs in with the operator's stored Claude Code login, which
 * `HOME` and `USER` find. `XDG_*` is kept so pnpm in the session uses the cache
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
 * With `timeoutMs`, a turn still running after that long is stopped (SIGTERM,
 * then SIGKILL ten seconds later), and resolves with whatever result event it
 * had written, usually none. When `claude` cannot be started, the error goes
 * through `err` and the promise rejects with an ExitError(1) (lib/io.mjs),
 * which the command turns into its exit code. When `signal` is aborted the
 * turn is stopped the same way and the promise rejects with an
 * ExitError(STOPPED_EXIT), as it does at once for a signal already aborted.
 *
 * The turn is over once `claude` writes its first `result` event, but a
 * headless `claude` does not exit while a background task it started (a
 * `run_in_background` Bash command such as `sleep 540`, or a background agent)
 * is still running, and it may wake for that task's notification and write
 * more events. So `resultGraceMs` (default ten seconds) after the first result
 * event, a `claude` still running is stopped the same way, and the promise
 * resolves with the last result event it wrote.
 * @param {{ args: string[], prompt: string, cwd: string, log: string, resumeId?: string, timeoutMs?: number, resultGraceMs?: number, onEvent?: (event: any) => void, err?: (text: string) => void, signal?: AbortSignal }} turn
 * @returns {Promise<any>}
 */
export function runSession({
  args,
  prompt,
  cwd,
  log,
  resumeId,
  timeoutMs,
  resultGraceMs = RESULT_GRACE_MS,
  onEvent = () => {},
  err = (text) => console.error(text),
  signal,
}) {
  const cli = [...args, ...(resumeId ? ["--resume", resumeId] : []), prompt];
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ExitError(STOPPED_EXIT));
      return;
    }
    const child = spawn("claude", cli, {
      cwd,
      env: sessionEnv(process.env),
      stdio: ["ignore", "pipe", "pipe"],
    });
    /** @type {NodeJS.Timeout[]} */
    const timers = [];
    if (timeoutMs)
      timers.push(
        setTimeout(() => {
          err(`the session ran past ${Math.round(timeoutMs / 60000)} minutes; stopping it`);
          child.kill("SIGTERM");
          timers.push(setTimeout(() => child.kill("SIGKILL"), 10_000));
        }, timeoutMs),
      );
    let stopped = false;
    const stop = () => {
      stopped = true;
      err("stopping the session");
      child.kill("SIGTERM");
      timers.push(setTimeout(() => child.kill("SIGKILL"), 10_000));
    };
    signal?.addEventListener("abort", stop, { once: true });
    let failed = false;
    child.on("error", (e) => {
      failed = true;
      signal?.removeEventListener("abort", stop);
      for (const t of timers) clearTimeout(t);
      err(`could not start claude: ${e.message}`);
      reject(new ExitError(1));
    });
    let buffer = "";
    let result = null;
    const handle = (line) => {
      if (!line.trim()) return;
      appendFileSync(log, `${line}\n`);
      try {
        const event = JSON.parse(line);
        if (event.type === "result") {
          if (!result)
            timers.push(
              setTimeout(() => {
                err("the session wrote its result but has not exited; stopping it");
                child.kill("SIGTERM");
                timers.push(setTimeout(() => child.kill("SIGKILL"), 10_000));
              }, resultGraceMs),
            );
          result = event;
        }
        onEvent(event);
        for (const block of event.message?.content ?? []) {
          if (block.type === "tool_use")
            err(
              `  ${block.name} ${block.input?.command ?? block.input?.file_path ?? block.input?.pattern ?? ""}`.slice(
                0,
                200,
              ),
            );
        }
      } catch {
        // a partial or non-JSON line; it is in the log
      }
    };
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      for (let nl = buffer.indexOf("\n"); nl >= 0; nl = buffer.indexOf("\n")) {
        handle(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
      }
    });
    // The child's stderr, passed on line by line.
    let errBuffer = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      errBuffer += chunk;
      for (let nl = errBuffer.indexOf("\n"); nl >= 0; nl = errBuffer.indexOf("\n")) {
        err(errBuffer.slice(0, nl));
        errBuffer = errBuffer.slice(nl + 1);
      }
    });
    child.on("close", () => {
      signal?.removeEventListener("abort", stop);
      for (const t of timers) clearTimeout(t);
      if (failed) return;
      handle(buffer);
      if (errBuffer) err(errBuffer);
      if (stopped) reject(new ExitError(STOPPED_EXIT));
      else resolve(result);
    });
  });
}
