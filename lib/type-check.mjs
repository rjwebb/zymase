// @ts-check
/**
 * `zymase check`'s type check of a packet's removals and renames: whether a
 * file outside the packet's Scope stops type-checking once the export, field,
 * argument, table entry or file the Suggested fix removes, renames or changes
 * is changed. Searching for a name's text misses destructuring, spreads and
 * fields passed on under another name; the type checker does not.
 *
 * typeCheckRemovals() never touches the operator's checkout, except for git's
 * own worktree bookkeeping:
 *
 * 1. It runs `git fetch origin main` and reads origin/main's root
 *    package.json (`git show origin/main:package.json`). With no `typecheck`
 *    script it skips (state `skipped`): the station always runs that script
 *    (`pnpm run typecheck`, stationChecks() in lib/build.mjs), so it is the
 *    typecheck command.
 * 2. It removes any worktree a check that was killed left (one `git worktree
 *    list --porcelain` lists under a `zymase-check-` directory of the
 *    temporary directory whose check process is gone), runs `git worktree
 *    prune`, makes a scratch directory `zymase-check-*` under os.tmpdir(), and
 *    in it a worktree of origin/main on a detached HEAD (no branch is made).
 * 3. It runs one Claude Code session in that worktree (claude's default model
 *    unless `model` is given, capped at `budget` USD and 30 turns, hooks off,
 *    Read, Edit and Write only, no Bash), with the packet's Suggested fix and
 *    Scope, told to make only the removals, renames and signature changes the
 *    Suggested fix names, each in the file that defines it, without updating
 *    callers or writing new code, and to answer with each change
 *    (REMOVALS_SCHEMA). No changes: state `ran`, no problems, nothing more.
 * 4. Otherwise it installs dependencies (installDependencies() in
 *    lib/build.mjs), starts the check sandbox and runs `pnpm run typecheck`
 *    there, as `zymase build` runs its checks. Each tsc diagnostic
 *    (`<file>(<line>,<col>): error TS<n>: <message>`, also after the
 *    `<package dir> <script>: ` prefix `pnpm -r` adds) in a file outside Scope
 *    is a problem, except that, when there are any, the session's edits are
 *    set aside (`git reset --hard` and `git clean -fd` in the worktree, not
 *    `git stash`, whose stack the checkout's worktrees share) and the
 *    typecheck runs again on the clean tree, and each
 *    diagnostic it gives too (the same file, line and message: an error
 *    already on main) is dropped. A problem's `name` is the first change name
 *    that appears as a whole word in its message, else every change name
 *    joined with " or ".
 * 5. Always, however it ends (a failure, a timeout, `signal` aborted, SIGINT
 *    or SIGTERM), it removes the worktree (`git worktree remove --force`, then
 *    `git worktree prune`) and the scratch directory.
 *
 * A git, session, install, sandbox or typecheck failure gives state `failed`
 * with a one-line note; it never throws, except ExitError(STOPPED_EXIT) when
 * stopped.
 */
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { installDependencies, runCommand, SAFE_GIT } from "./build.mjs";
import {
  checkSandboxSettings,
  checkWriteRules,
  inScope,
  pathIn,
  readDenials,
  readRules,
  scopePaths,
} from "./factory.mjs";
import { ExitError, STOPPED_EXIT } from "./io.mjs";
import { packetSessionSettings } from "./packet.mjs";
import { checkCommand, startSandbox } from "./sandbox.mjs";
import { runSession } from "./session.mjs";

/** The prefix of the scratch directories under os.tmpdir(). */
const PREFIX = "zymase-check-";

/** The session's answer: each removal, rename or signature change it made. */
export const REMOVALS_SCHEMA = {
  type: "object",
  properties: {
    changes: {
      type: "array",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          kind: { type: "string", enum: ["removed", "renamed", "changed"] },
          file: { type: "string" },
          to: { type: "string" },
        },
        required: ["name", "kind", "file"],
      },
    },
  },
  required: ["changes"],
};

/** The rules appended to the session's system prompt. */
export const REMOVALS_RULES = `You are in a throwaway git worktree of the repository. A task packet (an issue) is below. Make in this worktree only the removals, renames and signature changes its Suggested fix names: an export, a field or argument of what an export takes or returns, a table or defaults entry, or a file. Make each in the file that defines it. Do not update callers, do not write new code, and do not run anything. Answer with each change you made: its name (the name as code reads it), its kind (removed, renamed or changed), the file you changed, and for a rename the new name in "to". When the Suggested fix removes or renames nothing, make no edit and answer with no changes.`;

/**
 * @typedef {{ file: string, line: number, name: string, message: string }} Problem
 * @typedef {{ state: "ran" | "skipped" | "failed", note?: string, problems: Problem[], cost: number }} TypeCheckResult
 * @typedef {{ name: string, kind: string, file: string, to?: string }} Change
 * @typedef {{
 *   session: typeof runSession,
 *   install: (pm: any, cwd: string, logDir: string) => Promise<{ ok: boolean, tail: string }>,
 *   typecheck: (run: { repoRoot: string, worktree: string, scratch: string, config: any, pm: any, signal: AbortSignal }) => Promise<{ ok: boolean, output: string }>,
 *   git: (args: string[], cwd: string) => Promise<string>,
 * }} Deps
 */

/**
 * Runs the repository's `typecheck` script in the worktree, in the check
 * sandbox, as `zymase build`'s station checks run (checkCommand()).
 * @type {Deps["typecheck"]}
 */
async function sandboxedTypecheck({ repoRoot, worktree, scratch, config, pm, signal }) {
  await startSandbox(checkSandboxSettings({ home: os.homedir(), repoRoot, scratch, config }));
  const r = await checkCommand({
    name: "typecheck",
    cmd: pm.bin,
    args: ["run", "typecheck"],
    cwd: worktree,
    logDir: scratch,
    scratch,
    signal,
    filesystem: checkWriteRules({ name: "typecheck", worktree, scratch, config }),
  });
  return { ok: r.ok, output: r.stdout || r.tail };
}

/** @type {Deps} */
const DEFAULT_DEPS = {
  session: runSession,
  install: installDependencies,
  typecheck: sandboxedTypecheck,
  git: (args, cwd) => runCommand("git", [...SAFE_GIT, ...args], cwd),
};

/**
 * tsc's diagnostics in a typecheck's output, as paths from the worktree root.
 * @param {string} output
 * @param {string} worktree
 * @returns {{ file: string, line: number, message: string }[]}
 */
export function parseDiagnostics(output, worktree) {
  const found = [];
  const seen = new Set();
  for (const raw of output.split("\n")) {
    const m = raw.trim().match(/^(?:(\S+) [\w:.-]+: )?(.+?)\((\d+),\d+\): error (TS\d+: .*)$/);
    if (!m) continue;
    const [, dir, file, line, message] = m;
    const abs = path.resolve(worktree, dir ?? "", file);
    const d = {
      file: path.relative(worktree, abs).split(path.sep).join("/"),
      line: Number(line),
      message,
    };
    const key = `${d.file}\n${d.line}\n${d.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    found.push(d);
  }
  return found;
}

/**
 * The change a diagnostic's message names: the first change name that
 * appears in it as a whole word, else every change name joined with " or ".
 * @param {string} message
 * @param {Change[]} changes
 */
function changeNamed(message, changes) {
  const names = [...new Set(changes.map((c) => c.name).filter(Boolean))];
  const escaped = (/** @type {string} */ s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const hit = names.find((n) => new RegExp(`(^|[^\\w$])${escaped(n)}($|[^\\w$])`).test(message));
  return hit ?? names.join(" or ");
}

/** A one-line reason from an error. */
const why = (/** @type {any} */ e) =>
  String(e?.stderr || e?.message || e)
    .trim()
    .split("\n")[0];

/**
 * Removes the worktrees a killed check left: those under a `zymase-check-`
 * directory of the temporary directory whose check process is gone.
 * @param {Deps["git"]} git
 * @param {string} repoRoot
 */
async function removeLeftovers(git, repoRoot) {
  const tmp = realpathSync(os.tmpdir());
  const listed = (await git(["worktree", "list", "--porcelain"], repoRoot))
    .split("\n")
    .filter((l) => l.startsWith("worktree "))
    .map((l) => l.slice("worktree ".length));
  for (const wt of listed) {
    const scratch = path.dirname(wt);
    if (path.dirname(scratch) !== tmp || !path.basename(scratch).startsWith(PREFIX)) continue;
    if (alive(scratch)) continue;
    await git(["worktree", "remove", "--force", wt], repoRoot).catch(() => "");
    rmSync(scratch, { recursive: true, force: true });
  }
  await git(["worktree", "prune"], repoRoot);
}

/** Whether the check that made `scratch` (its pid file) is still running. */
function alive(/** @type {string} */ scratch) {
  try {
    const pid = Number(readFileSync(path.join(scratch, "pid"), "utf8"));
    if (!pid) return false;
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Tries the packet's removals and renames in a throwaway worktree of
 * origin/main and reports the files outside its Scope that stop
 * type-checking (see the module comment).
 * @param {{ repoRoot: string, packet: Record<string, string>, config: any, manager: any, budget?: string, model?: string, signal?: AbortSignal, err?: (text: string) => void }} run
 * @param {Partial<Deps>} [deps] stand-ins, for tests
 * @returns {Promise<TypeCheckResult>}
 */
export async function typeCheckRemovals(
  { repoRoot, packet, config, manager, budget = "1", model, signal, err = () => {} },
  deps = {},
) {
  const { session, install, typecheck, git } = { ...DEFAULT_DEPS, ...deps };
  /** @type {TypeCheckResult} */
  const result = { state: "ran", problems: [], cost: 0 };
  /** @type {(note: string) => TypeCheckResult} */
  const failed = (note) => ({ ...result, state: "failed", note });
  if (signal?.aborted) throw new ExitError(STOPPED_EXIT);

  try {
    await git(["fetch", "origin", "main"], repoRoot);
    const pkg = JSON.parse(await git(["show", "origin/main:package.json"], repoRoot));
    if (!pkg?.scripts?.typecheck)
      return {
        ...result,
        state: "skipped",
        note: "origin/main's package.json has no typecheck script, so the removals and renames were not type-checked",
      };
    await removeLeftovers(git, repoRoot);
  } catch (e) {
    return failed(`could not type-check the removals and renames: ${why(e)}`);
  }

  const scratch = realpathSync(mkdtempSync(path.join(os.tmpdir(), PREFIX)));
  writeFileSync(path.join(scratch, "pid"), String(process.pid));
  const worktree = path.join(scratch, "worktree");
  const stop = new AbortController();
  const abort = () => stop.abort();
  signal?.addEventListener("abort", abort, { once: true });
  process.on("SIGINT", abort);
  process.on("SIGTERM", abort);
  let added = false;
  try {
    await git(["worktree", "add", "--detach", worktree, "origin/main"], repoRoot);
    added = true;
    err(
      "type-checking the Suggested fix's removals and renames in a throwaway worktree of origin/main",
    );
    const r = await session({
      args: [
        "--print",
        "--output-format",
        "stream-json",
        "--verbose",
        "--max-turns",
        "30",
        "--max-budget-usd",
        budget,
        "--settings",
        packetSessionSettings(),
        "--allowedTools",
        ...readRules(),
        "Edit(./**)",
        "Write(./**)",
        "--disallowedTools",
        ...readDenials(config),
        "Bash",
        "WebFetch",
        "WebSearch",
        "NotebookEdit",
        "--json-schema",
        JSON.stringify(REMOVALS_SCHEMA),
        "--append-system-prompt",
        REMOVALS_RULES,
        ...(model ? ["--model", model] : []),
      ],
      prompt: `## Suggested fix\n\n${packet["Suggested fix"] ?? ""}\n\n## Scope\n\n${packet.Scope ?? ""}`,
      cwd: worktree,
      log: path.join(scratch, "session.jsonl"),
      err,
      signal: stop.signal,
    });
    result.cost = Number(r?.total_cost_usd) || 0;
    /** @type {Change[]} */
    const changes = Array.isArray(r?.structured_output?.changes) ? r.structured_output.changes : [];
    if (!changes.length) return result;
    err(
      `the session made ${changes.length} change${changes.length === 1 ? "" : "s"}: ${changes.map((c) => c.name).join(", ")}; installing and type-checking`,
    );

    const installed = await install(manager, worktree, scratch);
    if (!installed.ok)
      return failed(
        `could not type-check the removals and renames: ${manager.bin} ${manager.install[0]} failed in the worktree`,
      );
    const run = () =>
      typecheck({ repoRoot, worktree, scratch, config, pm: manager, signal: stop.signal });
    const first = await run();
    const diagnostics = parseDiagnostics(first.output, worktree);
    if (!first.ok && !diagnostics.length)
      return failed(
        "could not type-check the removals and renames: the typecheck failed with no diagnostic zymase could read",
      );
    const scope = scopePaths(packet.Scope ?? "", pathIn(repoRoot));
    let outside = diagnostics.filter((d) => !inScope(d.file, scope));
    if (outside.length) {
      // The session's edits are set aside by resetting the throwaway worktree, not with
      // `git stash`, whose stack every worktree of the checkout shares.
      await git(["reset", "--hard", "--quiet"], worktree);
      await git(["clean", "-fd", "--quiet"], worktree);
      const base = parseDiagnostics((await run()).output, worktree);
      const onMain = new Set(base.map((d) => `${d.file}\n${d.line}\n${d.message}`));
      outside = outside.filter((d) => !onMain.has(`${d.file}\n${d.line}\n${d.message}`));
    }
    result.problems = outside.map((d) => ({ ...d, name: changeNamed(d.message, changes) }));
    return result;
  } catch (e) {
    if (stop.signal.aborted || (e instanceof ExitError && e.code === STOPPED_EXIT))
      throw new ExitError(STOPPED_EXIT);
    return failed(`could not type-check the removals and renames: ${why(e)}`);
  } finally {
    signal?.removeEventListener("abort", abort);
    process.off("SIGINT", abort);
    process.off("SIGTERM", abort);
    if (added || existsSync(worktree))
      await git(["worktree", "remove", "--force", worktree], repoRoot).catch(() => "");
    await git(["worktree", "prune"], repoRoot).catch(() => "");
    rmSync(scratch, { recursive: true, force: true });
  }
}
