// @ts-check
/**
 * The sandbox the factory station (scripts/factory.mjs) runs code the
 * session wrote in: lint, typecheck, test, check-config and the packet's
 * commands. None of them runs with the operator's network, credentials or
 * write access. The sandbox is @anthropic-ai/sandbox-runtime's (`srt`), the
 * one Claude Code's own Bash sandbox is built on: macOS's sandbox-exec, or
 * bubblewrap on Linux (which also needs `socat` and `ripgrep`). Its settings
 * are checkSandboxSettings() and, per check, checkWriteRules(), both in
 * scripts/lib/factory.mjs.
 *
 * No check may look up macOS mach services, except the config's screenshots
 * command (`screenshots` in lib/factory.mjs), whose browser needs some: it
 * gets the config's `screenshots.allowMachLookup` for its own run. srt reads
 * `network.allowMachLookup` from the sandbox's config, not from a command's
 * own, so checkCommand() sets it with SandboxManager.updateConfig() for the
 * wrap and puts the earlier network config back straight after, whether the
 * wrap succeeds or throws. Its network and write rules are every other
 * check's.
 *
 * startSandbox() fails when the platform or its dependencies cannot sandbox,
 * and the station then stops before any session runs: a check is never run
 * outside the sandbox.
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { SandboxManager } from "@anthropic-ai/sandbox-runtime";
import { CHECK_TIMEOUT_MS } from "./factory.mjs";
import { ExitError, STOPPED_EXIT } from "./io.mjs";
import { sessionEnv } from "./session.mjs";

/** The most output one check keeps, in characters; the rest is cut from the front. */
const MAX_OUTPUT = 16 * 1024 * 1024;

/**
 * Starts a sandbox with srt's settings, as checkSandboxSettings() writes
 * them. Throws with what is missing when this machine cannot sandbox.
 * @param {string} settings JSON
 */
export async function startSandbox(settings) {
  if (!SandboxManager.isSupportedPlatform())
    throw new Error(`srt cannot sandbox commands on ${process.platform}`);
  const deps = await SandboxManager.checkDependenciesAsync();
  if (deps.errors.length) throw new Error(deps.errors.join("; "));
  await SandboxManager.initialize(JSON.parse(settings));
  if (!SandboxManager.isSandboxingEnabled()) throw new Error("srt did not enable its sandbox");
}

/**
 * Quotes a value for the shell srt runs the command with, as one argument.
 * @param {string} value
 */
function quote(value) {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
}

/**
 * The environment a check runs with: the session's (sessionEnv(), which
 * carries none of the operator's tokens), with the temporary directory and
 * the configuration home moved into the run's sandbox directory, so a tool
 * such as wrangler neither reads the operator's login nor writes outside the
 * sandbox, and then `extra`.
 * @param {Record<string, string | undefined>} env
 * @param {string} scratch a directory the sandbox may write
 * @param {Record<string, string>} [extra]
 */
export function checkEnv(env, scratch, extra = {}) {
  return {
    ...sessionEnv(env),
    ...extra,
    TMPDIR: path.join(scratch, "tmp"),
    XDG_CONFIG_HOME: path.join(scratch, "config"),
    WRANGLER_SEND_METRICS: "false",
    CI: "1",
  };
}

/**
 * Calls `wrap` with `names` in the sandbox's `network.allowMachLookup`, and
 * then puts the sandbox's earlier config back, whether `wrap` returns or
 * throws. srt reads `allowMachLookup` only from the sandbox's own config
 * (not a command's `customConfig`), and bakes it into the command's profile
 * when it wraps the command.
 * @template T
 * @param {string[]} names
 * @param {() => Promise<T>} wrap
 * @returns {Promise<T>}
 */
async function withMachLookup(names, wrap) {
  const earlier = SandboxManager.getConfig();
  if (!earlier) throw new Error("checkCommand ran before the sandbox started");
  SandboxManager.updateConfig({
    ...earlier,
    network: { ...earlier.network, allowMachLookup: [...names] },
  });
  try {
    return await wrap();
  } finally {
    SandboxManager.updateConfig(earlier);
  }
}

/**
 * Runs one command in the sandbox and returns whether it passed, the last
 * lines of its output (stdout and stderr together, which also go to
 * `check-<name>.log` in `logDir`), and its stdout alone. A command that runs
 * past CHECK_TIMEOUT_MS is killed, with everything it started, and fails.
 * Lines the sandbox logged for what it refused are added to the output, so a
 * repair round sees why a command failed. `filesystem` is the command's own
 * `allowWrite` and `denyWrite` (checkWriteRules()), in place of the
 * sandbox's; `env` adds variables. `machLookup`, when not empty, lists the
 * macOS mach services this command alone may look up (srt's
 * `network.allowMachLookup`): it is set in the sandbox's config while the
 * command is wrapped, srt's seatbelt profile taking it then, and the earlier
 * network config is put back before the command runs, even when the wrap
 * throws, so no other check gets it. When `signal` is aborted the command is
 * killed, with everything it started, and checkCommand() throws an
 * ExitError(STOPPED_EXIT) (lib/io.mjs).
 * @param {{ name: string, cmd: string, args: string[], cwd: string, logDir: string, scratch: string, timeoutMs?: number, filesystem?: { allowWrite: string[], denyWrite: string[] }, env?: Record<string, string>, machLookup?: string[], signal?: AbortSignal }} check
 * @returns {Promise<{ name: string, command: string, ok: boolean, tail: string, stdout: string }>}
 */
export async function checkCommand({
  name,
  cmd,
  args,
  cwd,
  logDir,
  scratch,
  timeoutMs = CHECK_TIMEOUT_MS,
  filesystem,
  env: extra,
  machLookup = [],
  signal,
}) {
  if (signal?.aborted) throw new ExitError(STOPPED_EXIT);
  const command = [cmd, ...args].join(" ");
  const env = checkEnv(process.env, scratch, extra);
  mkdirSync(env.TMPDIR, { recursive: true });
  // srt sets the sandboxed command's TMPDIR from the host's CLAUDE_CODE_TMPDIR
  // (default /tmp/claude, which it always leaves writable), so the command's
  // temporary files land in the run's directory too.
  process.env.CLAUDE_CODE_TMPDIR = env.TMPDIR;
  mkdirSync(env.XDG_CONFIG_HOME, { recursive: true });
  const commandId = randomBytes(16).toString("base64url");
  // The sandbox's read rules stay; the command's write rules replace the sandbox's.
  const base = SandboxManager.getConfig()?.filesystem;
  const customConfig = filesystem && base ? { filesystem: { ...base, ...filesystem } } : undefined;
  if (filesystem && !base) throw new Error("checkCommand ran before the sandbox started");
  const wrap = () =>
    SandboxManager.wrapWithSandbox(
      [cmd, ...args].map(quote).join(" "),
      undefined,
      customConfig,
      undefined,
      { commandId, commandText: command },
    );
  const wrapped = machLookup.length ? await withMachLookup(machLookup, wrap) : await wrap();
  const { output, stdout, ok, timedOut } = await new Promise((resolve) => {
    let out = "";
    let stdout = "";
    const keep = (/** @type {string} */ chunk) => {
      out += chunk;
      if (out.length > MAX_OUTPUT) out = out.slice(-MAX_OUTPUT);
    };
    const keepStdout = (/** @type {string} */ chunk) => {
      keep(chunk);
      stdout += chunk;
      if (stdout.length > MAX_OUTPUT) stdout = stdout.slice(-MAX_OUTPUT);
    };
    const child = spawn(wrapped, {
      cwd,
      env,
      shell: true,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let timedOut = false;
    const killGroup = () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        // already gone
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup();
    }, timeoutMs);
    signal?.addEventListener("abort", killGroup, { once: true });
    child.stdout.setEncoding("utf8").on("data", keepStdout);
    child.stderr.setEncoding("utf8").on("data", keep);
    child.on("error", (e) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", killGroup);
      resolve({ output: `${out}\ncould not start: ${e.message}`, stdout, ok: false, timedOut });
    });
    child.on("close", (code, killedBy) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", killGroup);
      resolve({ output: out, stdout, ok: code === 0 && killedBy === null && !timedOut, timedOut });
    });
  });
  let annotated = SandboxManager.annotateStderrWithSandboxFailures(commandId, output);
  if (timedOut) annotated += `\nkilled after ${Math.round(timeoutMs / 60000)} minutes`;
  SandboxManager.cleanupAfterCommand();
  writeFileSync(path.join(logDir, `check-${name}.log`), annotated);
  if (signal?.aborted) throw new ExitError(STOPPED_EXIT);
  return {
    name,
    command,
    ok,
    tail: annotated.trim().split("\n").slice(-40).join("\n"),
    stdout,
  };
}
