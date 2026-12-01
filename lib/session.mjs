// @ts-check
/**
 * One headless Claude Code turn for the factory's stations (scripts/factory.mjs,
 * scripts/packet.mjs): runs `claude` with the given arguments in `cwd`, appends
 * every stream-json event to `log`, prints one line per tool call, and
 * resolves with the final `result` event, or null when there was none.
 */
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";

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
 * had written, usually none.
 * @param {{ args: string[], prompt: string, cwd: string, log: string, resumeId?: string, timeoutMs?: number }} turn
 * @returns {Promise<any>}
 */
export function runSession({ args, prompt, cwd, log, resumeId, timeoutMs }) {
  const cli = [...args, ...(resumeId ? ["--resume", resumeId] : []), prompt];
  return new Promise((resolve) => {
    const child = spawn("claude", cli, {
      cwd,
      env: sessionEnv(process.env),
      stdio: ["ignore", "pipe", "inherit"],
    });
    /** @type {NodeJS.Timeout[]} */
    const timers = [];
    if (timeoutMs)
      timers.push(
        setTimeout(() => {
          console.error(
            `the session ran past ${Math.round(timeoutMs / 60000)} minutes; stopping it`,
          );
          child.kill("SIGTERM");
          timers.push(setTimeout(() => child.kill("SIGKILL"), 10_000));
        }, timeoutMs),
      );
    child.on("error", (e) => {
      console.error(`could not start claude: ${e.message}`);
      process.exit(1);
    });
    let buffer = "";
    let result = null;
    const handle = (line) => {
      if (!line.trim()) return;
      appendFileSync(log, `${line}\n`);
      try {
        const event = JSON.parse(line);
        if (event.type === "result") result = event;
        for (const block of event.message?.content ?? []) {
          if (block.type === "tool_use")
            console.error(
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
    child.on("close", () => {
      for (const t of timers) clearTimeout(t);
      handle(buffer);
      resolve(result);
    });
  });
}
