// @ts-check
/**
 * `zymase ui --watch`: for running zymase from a checkout of zymase while it
 * works on itself. It runs `zymase ui` as a child process and restarts it on
 * new code, so the checkout picks up each `git pull` by itself.
 *
 * It looks at the zymase checkout's HEAD every two seconds. When it moves
 * (a pull, a checkout, a commit), it runs `pnpm install --frozen-lockfile`
 * if package.json or pnpm-lock.yaml changed, and builds the web app aside
 * into ui/dist.<commit>/, so the running server keeps serving the old one.
 * Then it tells the server, which shows the update to open pages (the top
 * bar names the commit it is waiting to start) and exits once no job is
 * running or waiting (lib/ui-server.mjs), and starts the new code on the
 * same port, after moving that build to ui/dist/.
 * Open pages see the new server and reload by themselves, unless a draft has
 * unsaved edits, when they offer a Reload button instead. The job list is in
 * the server's memory, so a restart empties it.
 *
 * A failed install or build leaves the running server as it is; the next
 * commit is tried. A server that exits on its own (new code that crashes,
 * say) is started again at the next commit.
 *
 * Ctrl-C or SIGTERM stops the server and then the watcher, which exits 130.
 * The watcher waits for the server to exit, and sends it SIGKILL if it has
 * not exited 5 seconds after SIGTERM: a build in the server's process makes
 * srt (@anthropic-ai/sandbox-runtime) register SIGINT/SIGTERM handlers that
 * do not exit, and an orphaned server would keep the port and its
 * `gh webhook forward`.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The zymase package's own directory: the checkout watched and rebuilt. */
export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** How often HEAD is looked at, in milliseconds. */
const POLL_MS = 2000;

/** The files whose change means node_modules must be installed again. */
const INSTALL_FILES = ["package.json", "pnpm-lock.yaml"];

/**
 * Whether a change to `files` needs `pnpm install`.
 * @param {string[]} files paths relative to the package root
 */
export const needsInstall = (files) => files.some((f) => INSTALL_FILES.includes(f));

/**
 * Runs git in `root`, and returns its trimmed output, or null when it fails.
 * @param {string} root
 * @param {string[]} args
 */
function git(root, args) {
  const r = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

/**
 * Runs a command in `cwd` with its output on this process's, and resolves
 * with whether it exited 0.
 * @param {string} cwd
 * @param {string} command
 * @param {string[]} args
 * @returns {Promise<boolean>}
 */
function run(cwd, command, args) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, stdio: ["ignore", "inherit", "inherit"] });
    child.on("error", (e) => {
      console.error(`zymase ui --watch: ${command}: ${e.message}`);
      resolve(false);
    });
    child.on("exit", (code) => resolve(code === 0));
  });
}

/**
 * Stops `child`: sends it SIGTERM, then SIGKILL if it has not exited
 * `graceMs` later. Resolves with how it exited, at once if it already has.
 * SIGTERM alone may not stop the server: a build in its process makes srt
 * (@anthropic-ai/sandbox-runtime) register SIGINT/SIGTERM handlers that do
 * not exit.
 * @param {import("node:child_process").ChildProcess} child
 * @param {{ graceMs?: number }} [options]
 * @returns {Promise<{ code: number | null, signal: NodeJS.Signals | null }>}
 */
export function stopChild(child, { graceMs = 5000 } = {}) {
  if (child.exitCode !== null || child.signalCode !== null)
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  return new Promise((resolve) => {
    const timer = setTimeout(() => child.kill("SIGKILL"), graceMs);
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
    child.kill("SIGTERM");
  });
}

/**
 * Starts the supervisor. Resolves once the first server is listening; runs
 * until Ctrl-C. Each server it starts gets `--allow-host <name>` for each of
 * `allowHosts`, so a restarted server keeps the names.
 * @param {{ port: number, cwd?: string, root?: string, allowHosts?: string[] }} options
 */
export async function watchUi({ port, cwd = process.cwd(), root = PACKAGE_ROOT, allowHosts = [] }) {
  const head = () => git(root, ["rev-parse", "HEAD"]);
  if (!head())
    throw new Error(`--watch needs zymase run from a git checkout, and ${root} is not one`);
  const dist = path.join(root, "ui", "dist");
  /** @param {string} commit */
  const stagedDir = (commit) => path.join(root, "ui", `dist.${commit.slice(0, 12)}`);
  const bin = path.join(root, "bin", "zymase.mjs");
  const log = (/** @type {string} */ line) => console.log(`zymase ui --watch: ${line}`);

  /**
   * Builds the web app into its ui/dist.<commit>/, and resolves with whether it built.
   * @param {string} commit
   */
  const buildUi = async (commit) => {
    log(`building ${commit.slice(0, 7)}`);
    const built = await run(root, "pnpm", [
      "exec",
      "vite",
      "build",
      "--config",
      "ui/vite.config.mjs",
      "--outDir",
      stagedDir(commit),
      "--emptyOutDir",
      "--logLevel",
      "warn",
    ]);
    if (!built) rmSync(stagedDir(commit), { recursive: true, force: true });
    return built;
  };
  /**
   * Moves `commit`'s build into ui/dist/.
   * @param {string} commit
   */
  const swapDist = (commit) => {
    const staged = stagedDir(commit);
    if (!existsSync(staged)) return;
    rmSync(dist, { recursive: true, force: true });
    renameSync(staged, dist);
  };

  /** @type {import("node:child_process").ChildProcess | null} */
  let child = null;
  /** the commit the running server's code is, or the one being started */
  let serving = /** @type {string} */ (head());
  /** the newest commit built and waiting for the server to restart into */
  let pending = /** @type {string | null} */ (null);
  /** the last commit looked at, built or not */
  let seen = serving;
  let busy = false;
  let currentPort = port;
  let shownUrl = "";
  let stopping = false;

  /** @type {(value?: unknown) => void} */
  let firstListening = () => {};
  const listening = new Promise((resolve) => {
    firstListening = resolve;
  });

  // Each server is started on the port the last one listened on, so a restart
  // keeps the URL (the first takes `port`, or a free one when it is taken).
  const start = () => {
    swapDist(serving);
    const args = [bin, "ui", "--port", String(currentPort)];
    for (const name of allowHosts) args.push("--allow-host", name);
    const started = spawn(process.execPath, args, {
      cwd,
      stdio: ["inherit", "inherit", "inherit", "ipc"],
      env: { ...process.env, ZYMASE_UI_SUPERVISED: "1" },
    });
    child = started;
    started.on("message", (/** @type {any} */ message) => {
      if (message?.type !== "listening") return;
      currentPort = message.port;
      if (message.url !== shownUrl) {
        shownUrl = message.url;
        console.log(`zymase ui: open ${message.url}\n(Ctrl-C stops)`);
      } else log(`restarted on ${serving.slice(0, 7)}`);
      firstListening();
    });
    started.on("exit", (code, signal) => {
      if (child === started) child = null;
      if (stopping) return;
      // The first server never listened: nothing to keep running.
      if (!shownUrl) process.exit(code || 1);
      if (code === 0 && pending) {
        serving = pending;
        pending = null;
        start();
        return;
      }
      log(`the server exited (${signal ?? `code ${code}`}); it starts again at the next commit`);
    });
  };

  const check = async () => {
    if (busy || stopping) return;
    const now = head();
    if (!now || now === seen) return;
    busy = true;
    const from = seen;
    seen = now;
    try {
      const changed = git(root, ["diff", "--name-only", from, now])?.split("\n") ?? [];
      if (needsInstall(changed)) {
        log("package.json or pnpm-lock.yaml changed; installing");
        if (!(await run(root, "pnpm", ["install", "--frozen-lockfile"]))) {
          log(`pnpm install failed; staying on ${serving.slice(0, 7)}`);
          return;
        }
      }
      if (!(await buildUi(now))) {
        log(`the build failed; staying on ${serving.slice(0, 7)}`);
        return;
      }
      // An older build still waiting for the restart is not needed now.
      if (pending) rmSync(stagedDir(pending), { recursive: true, force: true });
      pending = now;
      if (!child) {
        serving = now;
        pending = null;
        start();
        return;
      }
      const subject = git(root, ["log", "-1", "--format=%s", now]) ?? "";
      log(`${now.slice(0, 7)} is built; restarting once no job is running or waiting`);
      child.send({ type: "update", commit: now.slice(0, 7), subject });
    } finally {
      busy = false;
    }
  };

  // On Ctrl-C or SIGTERM, waits for the server to exit (stopChild sends it
  // SIGKILL 5 seconds after SIGTERM if it has not), then exits 130, so no
  // orphaned server keeps the port and `gh webhook forward`. A second signal
  // while stopping does nothing more: the SIGKILL timer already bounds the wait.
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    if (child) await stopChild(child);
    process.exit(130);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  // The first build, so ui/dist/ is the checkout's own app.
  if (!(await buildUi(serving))) throw new Error("the web app's build failed");
  start();
  setInterval(() => {
    check().catch((e) => log(`${e instanceof Error ? e.message : e}`));
  }, POLL_MS);
  await listening;
}
