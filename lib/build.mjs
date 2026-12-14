// @ts-check
/**
 * `zymase build`, the factory station: one GitHub issue, written with the
 * factory issue template, in; exactly one terminal state out: `PR_READY`,
 * `NO_OP`, `ESCALATE` or `RETRYABLE_FAILURE` (`STATES` in lib/factory.mjs).
 *
 * The station works on the repository it runs in (the nearest directory above
 * the current one holding `.git`, `checkoutRoot()`, and its name from `gh repo
 * view`), with the station config read from that checkout (`loadConfig()`;
 * the fields are described on `DEFAULT_CONFIG` in lib/factory.mjs).
 *
 * Every run starts with `zymase doctor`'s checks (doctorChecks() in
 * lib/doctor.mjs), all of them, the sandbox start included. When any fails,
 * `zymase build` writes each failed check to stderr as
 * `zymase build: <name>: <detail>` with what to do, writes nothing to stdout,
 * and exits 1 before any worktree, run directory, file written in the
 * repository or write to GitHub (doctor's own checks only read: `gh auth
 * status` and `gh repo view`). Step 2's sandbox start still runs, and a
 * machine that cannot sandbox there still ends the run as RETRYABLE_FAILURE.
 *
 * The station also detects the repository's package manager
 * (detectPackageManager() in lib/package-manager.mjs) from the root
 * package.json's `packageManager` field (the name before `@`) and which of
 * `pnpm-lock.yaml`, `package-lock.json` and `yarn.lock` is at the root: the
 * field alone, a single lockfile alone, or the field with that manager's
 * lockfile. Every install, session tool, sandbox directory and check command
 * below that names pnpm comes from the manager's entry in `PACKAGE_MANAGERS`
 * there, and pnpm is the only entry. When the field and the lockfile name
 * different managers, when there is more than one lockfile, when there is
 * neither, or when the manager has no entry, `zymase build` exits 1 with a
 * message naming what it found (doctor's "package manager" check), before any
 * worktree or session.
 *
 *   1. Reads the issue, its comments and its task packet
 *      (.github/ISSUE_TEMPLATE/factory.yml). A closed issue, or one whose
 *      "Blocked by" names an open issue (blockers() in lib/factory.mjs), is
 *      NO_OP. With `--stack-on <p>` the run's base is chosen here
 *      (stackBase() in lib/factory.mjs, from issue p's state and the open
 *      PRs from factory/ branches): main when issue p is closed (its work is
 *      merged), else the head branch of p's one open PR from a factory/<p>-…
 *      branch. When p is open with no such PR, or more than one, the run is
 *      NO_OP ("nothing to stack on yet: #p has no open PR"). Stacked on p's PR,
 *      a "Blocked by" naming p does not make the run NO_OP; any other open
 *      blocker still does. An empty required section, a section that appears twice
 *      (outside code fences; a reader and the station could act on different
 *      copies, readPacket()), a Scope that names no path in backticks
 *      (scopePaths()), or a Scope glob that begins with `*` (it matches a file
 *      in every directory, broadScopePaths()) is ESCALATE. No session runs for
 *      any of these.
 *
 *      The run belongs to the issue's bundle (lib/bundle.mjs), found locally
 *      (localBundle()): the bundle ID in the marker of a draft in
 *      .factory/packets/ for issue n, else the bundle that grew from or holds
 *      the issue. An issue with none, such as one written by hand, is not an
 *      error: once the run gets past step 1 the station mints a bundle for it,
 *      whose idea is the issue (`{ "issue": n }`). The bundle's record lists
 *      the run directory in `runs`.
 *   2. Makes a worktree, .claude/worktrees/factory-<n>-<id8> (worktreeName()),
 *      on a new factory/<n>-<id8>-<slug> branch (branchName()) from the
 *      run's base (origin/main, or with --stack-on origin/<the parent's PR
 *      branch>, fetched first along with main), and installs dependencies. <id8> is the first 8 hex
 *      characters of the bundle ID (shortBundleId()); the bundle's record
 *      lists the branch in `branches` and the worktree in `worktrees`. The
 *      `factory/` prefix is the station's alone, so it never touches a branch
 *      you made, even one checked out in a station worktree. An earlier run's
 *      worktree (.claude/worktrees/factory-<n> or factory-<n>-…, so one from
 *      before the names carried the ID is found too), or a local factory/<n>-…
 *      branch for the same issue number (or the factory/ branch checked out in
 *      such a worktree), stops the run with exit 1 and a message naming them
 *      (earlierRunLeftovers()). `--force` removes them first: the worktree
 *      with `git worktree remove --force` (discarding any uncommitted work in
 *      it) and each branch with `git branch -D`, and notes the earlier run's
 *      open PRs. It does this only on a real run that gets past step 1, and
 *      leaves earlier records in .factory/runs/ in place.
 *      It then starts the sandbox its checks run in (step 4), from
 *      @anthropic-ai/sandbox-runtime (`srt`, startSandbox() in
 *      lib/sandbox.mjs), the sandbox Claude Code's own Bash tool is built on.
 *      A machine that cannot sandbox ends the run as RETRYABLE_FAILURE before
 *      any session; the station never runs a check outside the sandbox.
 *   3. Runs one headless Claude Code session there (runSession() in
 *      lib/session.mjs) with CLAUDE.md, the station's rules appended to the
 *      system prompt (reproduce first, stay in scope, never loosen tests,
 *      check what it can before calling it uncertain, stopping without a
 *      change is a good outcome), the config's rules file,
 *      and a fixed tool list. It can read the worktree and the run's images
 *      directory (.factory/runs/<run>/images, readRules()); edit and write
 *      files inside the worktree only; delete and rename tracked files
 *      (`git rm`, `git mv`) and commit; run the package scripts (`pnpm run`,
 *      `pnpm --filter <package> run`), `vitest` and `tsc` through
 *      `pnpm exec`, and `pnpm add`, `install` and `remove` (pnpm's entry;
 *      sessionAllowedTools() builds the list from it), and `node`, so it can
 *      settle a one-off question with `node -e`. It cannot push, call
 *      gh, or run `npx`, `pnpm dlx` or any other binary through `pnpm exec`
 *      (sessionDeniedTools()); remove untracked files; edit, delete or move
 *      files in the worktree's .claude/; or read a `.env` file, the config's
 *      `denyRead` paths, or the operator's credentials under the home
 *      directory (readDenials(), HOME_CREDENTIALS: SSH and GPG keys, the gh,
 *      wrangler, npm, cloud and container logins, git's stored credentials
 *      (.git-credentials, .config/git/credentials) and .netrc, and Claude
 *      Code's own).
 *
 *      The settings the station passes to the session (`--settings`,
 *      sessionSettings()) turn its Bash sandbox on with no command exempt and
 *      no way to run one outside it. The sandbox lets the session reach the
 *      npm registry, write to the package manager's store and cache (pnpm's,
 *      from `pnpm store path` and `pnpm config get cache-dir`, so `pnpm add`
 *      works), and listen on local ports for test servers. The same settings
 *      turn off hooks and project MCP servers. `node`, and `pnpm run` with
 *      Edit, still let the session run arbitrary code inside that sandbox
 *      (the sandbox and the stripped environment below bound it, not the
 *      tool list), which is why the
 *      station decides the state from the facts it checks itself (step 5)
 *      and does not trust the claim.
 *
 *      The session starts with only PATH, HOME, USER, LOGNAME, SHELL, TERM,
 *      TMPDIR, the locale variables (LANG, LC_*) and the XDG_* variables
 *      (sessionEnv() in lib/session.mjs), so nothing it runs sees the
 *      operator's tokens (GH_TOKEN, cloud API tokens, …) or any ANTHROPIC_*
 *      or CLAUDE_* variable. It logs in with your stored Claude Code login
 *      (`claude`, then `/login`), not an ANTHROPIC_API_KEY in the
 *      environment. The station itself keeps its full environment for git
 *      and gh.
 *
 *      When the fix changes behaviour a spec records, the session updates the
 *      spec and the tests that check that behaviour with the code, and the
 *      PR's reviewer reads them together. A turn that runs past two hours
 *      (SESSION_TIMEOUT_MS) is stopped. Its final answer is a structured claim
 *      in the shape of CLAIM_SCHEMA (lib/factory.mjs): state, summary,
 *      reproduction before and after, checks run, and what it is unsure of.
 *
 *      Before the session starts, the station downloads the images in the
 *      issue's body and comments (markdown `![alt](url)` and HTML `<img>`;
 *      issueImages() in lib/factory.mjs, downloadIssueImages() in
 *      lib/issue-images.mjs) into the run's images/ directory, with your gh
 *      token, lists the files and where each came from at the end of the
 *      prompt (imagesNote()), and passes the directory with --add-dir; the
 *      session opens them with Read. Only https images on GitHub's hosts
 *      (github.com/user-attachments/… and *.githubusercontent.com) are
 *      fetched, outside code fences, at most 10 per issue and 10 MB each; a
 *      failed download only warns, and the prompt says which images could
 *      not be fetched. The prompt carries the issue body's text, not the
 *      comments'.
 *   4. On a PR_READY claim the station runs lint, typecheck, test and the
 *      config's `checks` itself, then the packet's commands (packetCommands()
 *      in lib/factory.mjs): each `pnpm` command in backticks under
 *      Reproduction and Validation that runs the `test`, `test:*`, `lint`,
 *      `typecheck` or `typecheck:*` script or a script one of the config's
 *      `checks` runs (at the root or under `--filter <package>`) or `tsc`, or
 *      `vitest` or `jest` when the root package.json depends on it
 *      (runnableTools()), written as plain words, with no quotes, pipes,
 *      variables, `<placeholders>` or ellipsis (`…`, `...`). It leaves out
 *      the config's `skipCommands`, a repeat of its own checks and anything
 *      else, and lists them in the evidence.
 *
 *      Each of these runs code the session wrote, so each runs in the
 *      sandbox started in step 2 (checkSandboxSettings(), checkWriteRules()
 *      in lib/factory.mjs; checkCommand() in lib/sandbox.mjs):
 *      - no network but local ports;
 *      - `lint` and the `readOnly` checks write nothing but the run's scratch
 *        directory, so they can only report;
 *      - `typecheck`, `test` and the packet's commands may also write build
 *        output in the worktree, but not its .claude/ or .git, and a check
 *        that leaves a tracked or untracked file changed fails;
 *      - none writes to pnpm's store or cache, which only the install writes
 *        to;
 *      - no reads of HOME_CREDENTIALS or the main checkout's .env files and
 *        `denyRead` paths;
 *      - the session's stripped environment, with TMPDIR and XDG_CONFIG_HOME
 *        in the run's scratch directory (checkEnv() in lib/sandbox.mjs), a
 *        new zymase-<issue>-* directory in the system's temporary directory,
 *        outside the checkout, since srt always denies writes to .git/config
 *        and .git/hooks beneath the station's working directory and a test
 *        may `git init` in its TMPDIR (srt sets the sandboxed TMPDIR from the
 *        station's CLAUDE_CODE_TMPDIR, which the station points there; srt
 *        also always leaves /tmp/claude writable);
 *      - at most 30 minutes per command (CHECK_TIMEOUT_MS).
 *
 *      So does the config's `operatorSteps` command that lists the pending
 *      operator steps (step 6). The output of a check, with the sandbox's own
 *      lines for anything it refused, goes to check-<name>.log in the run's
 *      directory. The station sends failures back to the same session
 *      (`--repairs <n>` rounds, default 1) while the run's budget lasts. Its
 *      own git calls in the worktree run with no hooks and no filesystem
 *      monitor.
 *   5. Decides the state from facts the session does not control, not the
 *      claim (decide() in lib/factory.mjs). The branch's files, commits and
 *      diff are taken against the run's base, so a stacked run's Scope,
 *      escalation and test checks see only its own changes, not its
 *      parent's. PR_READY needs commits, a clean
 *      tree and every check passing. Any change to the following makes it
 *      ESCALATE, for a human to look at, whatever the session claims (or when
 *      it gives no valid claim), and even when a check also failed
 *      (escalatingChanges(), escalationRules()):
 *      - the config's `escalate` paths;
 *      - .github/, any .claude/ directory, CLAUDE.md or .mcp.json;
 *      - the station config, .factory/config.json, and its rules file;
 *      - the lint, type and test configuration (biome.json, any .gitignore,
 *        which Biome reads, vitest*.config.*, tsconfig*.json,
 *        playwright*.config.*, eslint.config.*, .eslintrc*, jest.config.*,
 *        .nvmrc, the package manager's configuration files, pnpm's .npmrc and
 *        pnpm-workspace.yaml, and a package.json's `eslintConfig` or `jest`
 *        field, configFieldsChanged());
 *      - dependencies: the package manager's lockfile (pnpm-lock.yaml), or
 *        the `dependencies`, `devDependencies`, `peerDependencies`,
 *        `optionalDependencies` or package manager's own field (`pnpm`) of a
 *        package.json (dependenciesChanged());
 *      - a package.json's `scripts` or `bin` (scriptsChanged());
 *      - the tests themselves (weakenedTests()): a deleted JavaScript or
 *        TypeScript *.test.* or *.spec.* file (.js, .jsx, .ts, .tsx and their
 *        .m/.c forms), or, in one, an added `.skip(`, `.only(`, `.todo(`,
 *        `.fixme(` or the like, Jest's `xit(`, `xtest(`, `xdescribe(`, `fit(`
 *        or `fdescribe(`, or node:test's `{ skip: … }`, `{ only: … }` or
 *        `{ todo: … }` options;
 *      - lint (suppressedLint()): an added Biome or ESLint suppression comment
 *        (LINT_SUPPRESSION), in any file but Markdown, or a TypeScript
 *        suppression comment (TYPE_SUPPRESSION: `@ts-` followed by `ignore`,
 *        `expect-error` or `nocheck`) in a TypeScript file.
 *
 *      So does a changed file outside the packet's Scope (scopePaths(),
 *      inScope()): the paths in backticks under Scope, from the repository
 *      root, where a path is a file, a directory (with or without a trailing
 *      `/`) whose files it holds, or a glob with `*` and `**`. A span in
 *      backticks counts as a path when it has a `/` or a known file extension
 *      (.md, .mjs, .json and the like), or when it names a file or directory
 *      in the checkout, such as `lib` or `Makefile`; a new root file with no
 *      extension is named as `./Makefile`. A renamed file counts at its old
 *      path and its new one. A spec or a test changed alongside the code does
 *      not escalate by itself.
 *   6. Writes the issue, the session's events, each check's output,
 *      evidence.md (evidence()) and result.json to .factory/runs/<n>-<time>/,
 *      with the issue's images in its images/ and the list of them (URL,
 *      source, and the file or why it was skipped) in issue.json. issue.json
 *      and result.json carry the run's `bundle` ID (null only for a run that
 *      ended in step 1 with no bundle found), and the images/ directory, when
 *      there are images, holds a .zymase-bundle file with it. With --post, a
 *      PR_READY run, or an ESCALATE with commits, is pushed and opened as a
 *      PR with the evidence as its description (titled by prTitle(), the
 *      `gh pr create` arguments from prCreateArgs()): a PR_READY run's PR
 *      ready for review, not as a draft (and without auto-merge or approval),
 *      an ESCALATE's as a draft. The PR is opened against the run's base
 *      branch: main, or with --stack-on the parent's PR branch, which GitHub
 *      retargets to main when that branch is deleted on merge. The PR's number is added to the bundle's `prs`; any other run
 *      comments on the issue. The issue gets a factory:<state> label either
 *      way, the state lowercased with `-` for `_` (factory:pr-ready,
 *      factory:retryable-failure), and an opened PR gets it too. The evidence
 *      ends with the operator steps the config's `operatorSteps` command
 *      lists as pending (operatorStepsFrom()), as a checklist to do before
 *      the merge. Bundles are local: the build writes no bundle ID to GitHub
 *      (not in the PR's title or body, a comment, the issue's body or a
 *      label), apart from the <id8> in the branch's name.
 *      With --force, a run with a PR to open first closes the earlier run's
 *      open PRs ("Superseded by a new factory run.", SUPERSEDED_COMMENT),
 *      since GitHub opens no second PR from the same head, pushes with
 *      --force-with-lease, opens the new PR, comments its URL on each closed
 *      PR, and deletes the earlier run's remote branches whose names differ
 *      from the new branch. A run with no PR to open leaves the earlier PRs
 *      and remote branches alone.
 *
 * Without --post nothing leaves the machine, and a run with a PR to open
 * prints one shell command line (publishCommand()), with every value quoted,
 * that pushes the branch and opens the PR with the same title --post uses,
 * ready for review for a PR_READY run and a draft (`--draft`) for an ESCALATE
 * one, as --post opens it. When --force found earlier open PRs or remote branches, the line does
 * what --post does with --force, in the same order, joined by `&&`:
 * `gh pr close` for each earlier PR, `git push --force-with-lease`,
 * `gh pr create`, and `git push origin --delete` for each earlier remote
 * branch with another name. `--budget <usd>` caps the run's spend across the
 * session and its repair rounds (default 5): each turn gets what is left, and
 * no repair round starts once it is spent. `--model` picks the model.
 * `--effort <level>` sets the session's effort level, one of low, medium,
 * high, xhigh or max; anything else is refused (exit 2), and without it
 * claude's own default applies.
 *
 *   zymase build 123                  run, and report locally only
 *   zymase build 123 --post           run, then push and open the PR (a draft unless PR_READY) or comment
 *   zymase build 123 --force          remove the earlier run's worktree and branch, then run
 *   zymase build 123 --model opus     pass a model through to claude
 *   zymase build 123 --effort high    pass an effort level (low, medium, high, xhigh or max) through to claude
 *   zymase build 123 --budget 10      the run's spending cap in USD, across every session turn (default 5)
 *   zymase build 123 --repairs 2      repair rounds after failed checks (default 1)
 *   zymase build 12 --stack-on 11 --post  build on #11's open factory PR, and open the PR against its branch
 *   zymase build --help               the overview and the options
 *
 * Packets are drafted, revised, checked and posted with `zymase draft`,
 * `zymase revise`, `zymase check` and `zymase post` (lib/packet-command.mjs).
 * The issue number is the only argument: an unknown option, an extra word
 * (`zymase build draft 123`), a missing issue, an issue that is not a number,
 * a `--budget` or `--repairs` that is not a number, or a `--stack-on` that is
 * not an issue number or is the issue itself exits 2 with a message
 * on stderr (bin/zymase.mjs parses them), before any gh call or worktree. So
 * do `zymase` with no subcommand and an unknown subcommand.
 *
 * Each run that gets as far as its run directory is recorded in the action
 * log (lib/log.mjs), with its bundle and issue: `build-started` with the run
 * directory, then `build-finished` with its terminal state (null when it
 * ended before one), exit code, run directory and the URL of the PR it
 * opened (null when none), whatever ended it. `via` is `ui` with the job's ID
 * when `zymase ui` runs it, else `cli`.
 *
 * Uses your Claude Code login and your gh login. The worktree is left in place
 * after the run for inspection; `git worktree remove
 * .claude/worktrees/factory-<n>-<id8>` when done, or rerun the issue with
 * --force after revising its packet.
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { addToBundle, bundleForIssue, createBundle } from "./bundle.mjs";
import { doctorChecks } from "./doctor.mjs";
import {
  blockers,
  branchName,
  broadScopePaths,
  CHECK_TIMEOUT_MS,
  CLAIM_SCHEMA,
  checkoutRoot,
  checkSandboxSettings,
  checkWriteRules,
  claimFrom,
  configFieldsChanged,
  decide,
  dependenciesChanged,
  diffFacts,
  earlierRunLeftovers,
  escalatingChanges,
  evidence,
  imagesNote,
  issueImages,
  loadConfig,
  operatorStepsFrom,
  packetCommands,
  pathIn,
  prCreateArgs,
  prTitle,
  publishCommand,
  readDenials,
  readPacket,
  readRules,
  runnableTools,
  SESSION_TIMEOUT_MS,
  SUPERSEDED_COMMENT,
  scopePaths,
  scriptsChanged,
  sessionAllowedTools,
  sessionDeniedTools,
  sessionSettings,
  stackBase,
  suppressedLint,
  weakenedTests,
  worktreeName,
} from "./factory.mjs";
import { ExitError, exitCodeOf, terminalIo } from "./io.mjs";
import { downloadIssueImages } from "./issue-images.mjs";
import { recordAction, viaOf } from "./log.mjs";
import { detectPackageManager } from "./package-manager.mjs";
import { readDraft } from "./packet.mjs";
import { checkCommand, startSandbox } from "./sandbox.mjs";
import { runSession } from "./session.mjs";

const MAX_TURNS = 150;

/**
 * The ID of issue `number`'s bundle, found locally: first a draft in
 * `.factory/packets/` whose marker names the issue and a bundle, then the
 * bundle record that grew from or holds the issue. Null when there is none.
 * @param {string} repoRoot
 * @param {number} number
 * @returns {string | null}
 */
export function localBundle(repoRoot, number) {
  const packets = path.join(repoRoot, ".factory", "packets");
  if (existsSync(packets)) {
    for (const name of readdirSync(packets).sort()) {
      if (!name.endsWith(".md")) continue;
      try {
        const draft = readDraft(readFileSync(path.join(packets, name), "utf8"));
        if (draft.issue === number && draft.bundle) return draft.bundle;
      } catch {
        // An unreadable file is no draft.
      }
    }
  }
  return bundleForIssue(repoRoot, number);
}

/**
 * Runs `zymase build <number>`: works the issue to a terminal state, records
 * it, publishes it with `post`, and resolves with the exit code (0 or 1)
 * instead of exiting the process. Everything it prints goes through `io`
 * (lib/io.mjs). bin/zymase.mjs parses the command line before calling it.
 * @param {number} number the issue number
 * @param {{ post?: boolean, force?: boolean, model?: string, effort?: string, budget: string, repairs: number, stackOn?: number }} opts
 * @param {import("./io.mjs").Io} [io]
 * @param {Partial<import("./doctor.mjs").Probes>} [probes] stand-ins for doctorChecks()'s
 *   process calls, for tests; bin/zymase.mjs never passes them
 * @returns {Promise<number>}
 */
export async function build(number, opts, io = terminalIo(), probes = {}) {
  /** @type {BuildProgress} */
  const progress = { started: null, state: null, prUrl: null };
  /** @type {number | null} */
  let exitCode = null;
  try {
    await buildRun(number, opts, io, probes, progress);
    exitCode = 0;
    return 0;
  } catch (e) {
    exitCode = exitCodeOf(e);
    return exitCode;
  } finally {
    // A run that got as far as its run directory ends with `build-finished`,
    // whatever ended it.
    const { started } = progress;
    if (started)
      recordAction(started.repoRoot, {
        action: "build-finished",
        ...viaOf(io),
        bundle: started.bundle,
        issue: number,
        details: {
          state: progress.state,
          exitCode,
          runDir: started.runDir,
          prUrl: progress.prUrl,
        },
      });
  }
}

/**
 * What a run has reached, for its `build-finished` entry in the action log:
 * where it started (set with its `build-started` entry), its terminal state
 * and the URL of the PR it opened.
 * @typedef {{
 *   started: { repoRoot: string, runDir: string, bundle: string | null } | null,
 *   state: string | null,
 *   prUrl: string | null,
 * }} BuildProgress
 */

/**
 * The run itself; it ends by throwing an ExitError with the exit code.
 * @param {number} number
 * @param {{ post?: boolean, force?: boolean, model?: string, effort?: string, budget: string, repairs: number, stackOn?: number }} opts
 * @param {import("./io.mjs").Io} io
 * @param {Partial<import("./doctor.mjs").Probes>} probes
 * @param {BuildProgress} progress
 */
async function buildRun(number, opts, io, probes, progress) {
  const {
    post = false,
    force = false,
    model = "",
    effort = "",
    budget,
    repairs,
    stackOn = undefined,
  } = opts;

  // The repository worked on is the one the command runs in: its root, its station config
  // (.factory/config.json), its package manager, and its name on GitHub.
  // The root is found without git, as `zymase draft` finds it, so the package-manager check
  // below runs before any process call.
  const repoRoot = checkoutRoot(process.cwd());
  if (!repoRoot) {
    io.err(`zymase build: ${process.cwd()} is not in a git checkout`);
    throw new ExitError(1);
  }
  // zymase doctor's checks (lib/doctor.mjs), every one, the sandbox start included, before
  // any gh call, worktree, run directory or file write in the repository.
  const failed = (await doctorChecks(repoRoot, probes)).filter((c) => !c.ok);
  if (failed.length) {
    for (const c of failed) io.err(`zymase build: ${c.name}: ${c.detail}\n  ${c.fix}`);
    throw new ExitError(1);
  }
  const config = loadConfig(repoRoot);
  const detected = detectPackageManager(repoRoot);
  if (!detected.manager) {
    io.err(`zymase build: cannot tell the repository's package manager: ${detected.error}`);
    throw new ExitError(1);
  }
  const pm = detected.manager;
  const REPO = JSON.parse(
    execFileSync("gh", ["repo", "view", "--json", "nameWithOwner"], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }),
  ).nameWithOwner;
  const worktreesDir = path.join(repoRoot, ".claude", "worktrees");
  /**
   * What an earlier run of this issue left, found in step 2: its local branches,
   * and with --force the open PRs whose head is one of them.
   * @type {{ branches: string[], prs: { number: number, url: string }[] }}
   */
  const earlier = { branches: [], prs: [] };
  /**
   * The run's base, chosen in step 1 (stackBase()): the ref the worktree is
   * made from and the branch is diffed against, and the branch its PR is
   * opened against. origin/main and main unless --stack-on finds the parent's PR.
   */
  let BASE = "origin/main";
  let baseBranch = "main";

  /** Runs a command and returns its stdout; throws with its output on failure. */
  function run(cmd, cmdArgs, cwd = repoRoot) {
    return execFileSync(cmd, cmdArgs, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  }

  /** The open PRs whose head is one of `branches`. */
  function openPrs(branches) {
    return branches.flatMap((b) =>
      JSON.parse(
        run("gh", [
          "pr",
          "list",
          "-R",
          REPO,
          "--state",
          "open",
          "--head",
          b,
          "--json",
          "number,url",
        ]),
      ),
    );
  }

  /** Which of `branches` exist on origin. */
  function remoteBranches(branches) {
    if (!branches.length) return [];
    const heads = run("git", ["ls-remote", "--heads", "origin", ...branches])
      .split("\n")
      .map((l) => l.split("\t")[1]?.replace(/^refs\/heads\//, ""))
      .filter(Boolean);
    return branches.filter((b) => heads.includes(b));
  }

  /**
   * Where the package manager keeps its package store and its metadata cache,
   * which the session's sandbox lets `pnpm add` write to (its entry's `dirs`).
   */
  const packageDirs = () =>
    pm.dirs((cmd, cmdArgs) => run(cmd, cmdArgs), {
      platform: process.platform,
      home: os.homedir(),
      env: process.env,
    });

  /**
   * Runs the package manager's install (`pnpm install --frozen-lockfile
   * --prefer-offline`) in the new worktree, before any session has touched it,
   * and returns whether it passed and the last lines of its output. It runs
   * the base's lockfile, so it is not sandboxed; every later command that
   * runs the worktree's code is (checkCommand()).
   */
  function install(cwd, logDir) {
    const r = spawnSync(pm.bin, pm.install, {
      cwd,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      timeout: CHECK_TIMEOUT_MS,
    });
    const output = `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? `\n${r.error.message}` : ""}`;
    writeFileSync(path.join(logDir, "check-install.log"), output);
    return { ok: r.status === 0, tail: output.trim().split("\n").slice(-40).join("\n") };
  }

  /**
   * The options every station git command in the worktree runs with: no
   * filesystem monitor and no hooks, whatever the worktree's config says, so a
   * git call the station makes never runs a program the session named.
   */
  const SAFE_GIT = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"];

  // 1. The issue and its packet.
  const issueRaw = JSON.parse(
    run("gh", [
      "issue",
      "view",
      String(number),
      "-R",
      REPO,
      "--json",
      "number,title,body,state,labels,url,comments",
    ]),
  );
  const issue = {
    number: issueRaw.number,
    title: issueRaw.title,
    body: issueRaw.body ?? "",
    state: issueRaw.state,
    url: issueRaw.url,
    labels: issueRaw.labels.map((l) => l.name),
  };
  const runDir = path.join(
    repoRoot,
    ".factory",
    "runs",
    `${number}-${new Date().toISOString().replace(/[:.]/g, "-")}`,
  );
  mkdirSync(runDir, { recursive: true });
  /** A path as the bundle's record holds it, from the checkout's root. */
  const recorded = (/** @type {string} */ file) => path.relative(repoRoot, file);
  // The run's bundle, found locally; one is minted below once the run gets past step 1.
  /** @type {string | null} */
  let bundle = localBundle(repoRoot, number);
  /**
   * Writes the run's issue.json, stamped with its bundle ID.
   * @param {Record<string, unknown>} [extra]
   */
  const writeIssue = (extra = {}) =>
    writeFileSync(
      path.join(runDir, "issue.json"),
      `${JSON.stringify({ ...issue, ...extra, bundle }, null, 2)}\n`,
    );
  writeIssue();
  if (bundle) addToBundle(repoRoot, bundle, "runs", recorded(runDir));
  progress.started = { repoRoot, runDir: recorded(runDir), bundle };
  recordAction(repoRoot, {
    action: "build-started",
    ...viaOf(io),
    bundle,
    issue: number,
    details: { runDir: recorded(runDir), post, force, ...(stackOn ? { stackOn } : {}) },
  });
  // The images in the issue's body and comments, downloaded for the session in 3.
  const images = issueImages(issue.body, issueRaw.comments ?? []);
  const imagesDir = path.join(runDir, "images");
  io.err(`#${number} ${issue.title}\nrun directory: ${runDir}`);

  const { packet, missing, repeated } = readPacket(issue.body);

  /** Ends the run before any session: records and reports the state. */
  function endEarly(state, reasons, summary) {
    finish({
      state,
      reasons,
      claim: { state, summary, uncertainty: "No session ran." },
      checks: [],
      escalating: [],
      files: [],
      commits: [],
      cost: 0,
      worktree: null,
      branch: null,
    });
  }

  if (issue.state !== "OPEN")
    endEarly(
      "NO_OP",
      [`the issue is ${issue.state.toLowerCase()}`],
      "Nothing to do: the issue is not open.",
    );
  if (missing.length)
    endEarly(
      "ESCALATE",
      [`the task packet has no ${missing.map((m) => `"${m}"`).join(", ")}`],
      "The issue is not a complete task packet, so no session ran. Fill in the missing sections (the factory issue template has them) and run the station again.",
    );
  if (repeated.length)
    endEarly(
      "ESCALATE",
      [`the task packet repeats ${repeated.map((m) => `"${m}"`).join(", ")}`],
      "The issue has a section heading more than once, so a reader and the station could act on different copies; no session ran. Keep one copy of each section and run the station again.",
    );
  const scope = scopePaths(packet.Scope, pathIn(repoRoot));
  if (!scope.length)
    endEarly(
      "ESCALATE",
      ["the packet's Scope names no path in backticks"],
      "The station checks a run's changed files against the paths in backticks under Scope, and this Scope names none, so no session ran. Name the files and directories the change may touch, as paths in backticks, and run the station again.",
    );
  const broad = broadScopePaths(scope);
  if (broad.length)
    endEarly(
      "ESCALATE",
      [`the packet's Scope is too broad to check: ${broad.map((p) => `\`${p}\``).join(", ")}`],
      "The station checks a run's changed files against the paths under Scope, and this Scope names a glob that matches a file in every directory, so no session ran. Name the files and directories the change may touch and run the station again.",
    );
  /** An issue's state on GitHub (OPEN or CLOSED). */
  const issueState = (/** @type {number} */ n) =>
    JSON.parse(run("gh", ["issue", "view", String(n), "-R", REPO, "--json", "state"])).state;
  // The run's base: main, or with --stack-on the parent issue's one open factory PR branch.
  const chosen = stackBase({
    stackOn,
    issueState: stackOn ? issueState(stackOn) : null,
    prs: stackOn
      ? JSON.parse(
          run("gh", [
            "pr",
            "list",
            "-R",
            REPO,
            "--state",
            "open",
            "--search",
            "head:factory/",
            "--json",
            "number,headRefName",
            "--limit",
            "200",
          ]),
        )
      : [],
  });
  if ("reason" in chosen)
    endEarly(
      "NO_OP",
      [chosen.reason],
      `Nothing done yet: this run stacks on #${stackOn}, which has no single open factory PR to build on.`,
    );
  if ("ref" in chosen) {
    BASE = chosen.ref;
    baseBranch = chosen.branch;
  }
  // Stacked on the parent's open PR, being blocked by the parent does not stop the run.
  const open = blockers(packet["Blocked by"], REPO).filter(
    (n) => !(baseBranch !== "main" && n === stackOn) && issueState(n) === "OPEN",
  );
  if (open.length)
    endEarly(
      "NO_OP",
      [`blocked by open ${open.map((n) => `#${n}`).join(", ")}`],
      "Nothing done yet: an issue this one is blocked by is still open.",
    );
  if (baseBranch !== "main") io.err(`stacking on #${stackOn}'s open PR branch ${baseBranch}`);

  // The base branch, fetched before its package.json is read and the worktree made from it.
  run("git", ["fetch", "origin", ...new Set(["main", baseBranch])]);

  // The packet's commands the station runs after a PR_READY claim, each once,
  // with the test runners the worktree's root package.json (its base's) depends on.
  const rootPackageJson = (() => {
    try {
      return run("git", [...SAFE_GIT, "show", `${BASE}:package.json`]);
    } catch {
      return null;
    }
  })();
  const tools = runnableTools(rootPackageJson);
  const fromReproduction = packetCommands(packet.Reproduction, config, pm, tools);
  const fromValidation = packetCommands(packet.Validation, config, pm, tools);
  /** @type {{ name: string, args: string[] }[]} */
  const packetChecks = [];
  for (const { section, found } of [
    { section: "reproduction", found: fromReproduction },
    { section: "validation", found: fromValidation },
  ]) {
    for (const args of found.run)
      if (!packetChecks.some((c) => c.args.join(" ") === args.join(" ")))
        packetChecks.push({ name: `${section}-${packetChecks.length + 1}`, args });
  }
  const skipped = [...fromReproduction.skipped, ...fromValidation.skipped].filter(
    (s, i, all) => all.findIndex((t) => t.command === s.command) === i,
  );

  // Past step 1: an issue with no bundle gets one, which the run's names carry.
  if (!bundle) {
    bundle = createBundle(repoRoot, { idea: { issue: number } }).id;
    if (progress.started) progress.started.bundle = bundle;
    writeIssue();
    addToBundle(repoRoot, bundle, "runs", recorded(runDir));
  }
  const worktree = path.join(worktreesDir, worktreeName(number, bundle));

  // 3's prompts.
  const branch = branchName(issue, bundle);
  const rules = `You are working alone as one station on a software factory line: no human will answer questions during this run. You work on one GitHub issue, written as a task packet, in a fresh git worktree of this repository on branch ${branch}, made from ${BASE}.

Follow CLAUDE.md and the specs it points to. In addition, at this station:

- Reproduce first. Before changing code, run the packet's Reproduction and see it fail. If it does not fail on this branch, stop with NO_OP and say what you ran and saw. For a new feature, write the test that proves it first and see it fail.
- Stay in the packet's Scope and respect its Non-goals. Do not change unrelated behaviour, and do not invent requirements the packet does not state. The station compares the branch's changed files with the paths in backticks under Scope, and escalates the run if any file falls outside them.
- After you claim PR_READY, the station runs the \`${pm.bin}\` test, lint, typecheck and check commands in backticks under Reproduction and Validation, along with its own checks, and each must pass on your branch.
- Never loosen, skip or delete a test to make it pass, and never add a lint or type-check suppression: no \`biome-ignore\`, no \`eslint-disable\` in any form, and no \`@ts-ignore\`, \`@ts-expect-error\` or \`@ts-nocheck\`. When the fix changes behaviour a spec records, update the spec and the tests that check that behaviour, in the same commit as the code; say in "uncertainty" which spec sections you changed.
- Every Bash command runs in a sandbox with no network except the npm registry. Do not try to get around it; if a command needs something the sandbox refuses, stop with RETRYABLE_FAILURE and say what.
- The issue's images, from its body and its comments, are listed at the end of the prompt as files. Open each with the Read tool before you start work.
- Do not end your turn while any command you started is still running. This session is headless, and ending a turn ends the run.
- Add a dependency only when the packet's task needs it, with \`${pm.bin} ${pm.workspaceFlags[0]} <workspace package> ${pm.add} <dep>\` (or \`${pm.bin} ${pm.addRoot} <dep>\` for a root dev dependency), and commit \`${pm.lockfile}\` with the \`package.json\` change. Do not use ${[
    ...pm.deniedRunners,
  ]
    .reverse()
    .map((r) => `\`${r}\``)
    .join(" or ")}. A run that changes dependencies will be escalated to a human, which is expected.
- Stop with NO_OP when the packet's No-op rules apply, or when there is nothing to change. Stopping without a change is a good outcome when it is the right one.
- Stop with ESCALATE when the right change needs a decision the packet does not make; put the decision in "question".
- Stop with RETRYABLE_FAILURE when something outside the code got in the way (a tool, the network, a port in use), and say what.
- For PR_READY: commit your work on this branch with a message in CLAUDE.md's form (ending \`Closes #${number}\`), and run \`${pm.bin} ${pm.run} lint\`, \`${pm.bin} ${pm.run} typecheck\` and \`${pm.bin} ${pm.run} test\` until they pass. Do not push and do not open a PR; the station does that after running the checks itself. Leave no uncommitted changes.
- Write the commit message inline, with one \`git commit -m\` per paragraph (subject, body, \`Spec:\` note, \`Closes\` line). Do not write a message file or any other scratch file in the worktree.
- Delete or rename a tracked file with \`git rm\` or \`git mv\`. \`rm\` and \`git clean\` are not on this station's tool list, so an untracked file you create cannot be removed, and an untracked file left behind fails the run.
- Before you put something in "uncertainty", check whether a command or test you can run (\`node -e\`, a package script, a test) would settle it, and if so run it and report what it showed. "uncertainty" is for what you could not check.
- Your final answer is the structured result: the state, a summary, for any state but PR_READY the one-sentence cause in "reason", the reproduction before and after, the checks you ran with their outcomes, and an honest note of what you are unsure of. Report evidence, not impressions.${config.rulesText ? `\n${config.rulesText}` : ""}`;

  let prompt = `Work on GitHub issue #${number}: ${issue.title}
${issue.url}

${issue.body}`;

  // The spending cap goes on each turn as what is left of the run's budget (session()).
  const claudeArgs = [
    "--print",
    "--output-format",
    "stream-json",
    "--verbose",
    "--max-turns",
    String(MAX_TURNS),
    "--allowedTools",
    ...readRules(images.length ? [imagesDir] : []),
    ...sessionAllowedTools(pm),
    "--disallowedTools",
    ...readDenials(config),
    ...sessionDeniedTools(pm),
    // --add-dir takes several values, so it sits before an option that takes one.
    ...(images.length ? ["--add-dir", imagesDir] : []),
    "--settings",
    sessionSettings(packageDirs()),
    "--json-schema",
    JSON.stringify(CLAIM_SCHEMA),
    "--append-system-prompt",
    rules,
    ...(model ? ["--model", model] : []),
    ...(effort ? ["--effort", effort] : []),
  ];

  // 2. The worktree. An earlier run's worktree or branches stop the run unless
  // --force, which removes them (and finds the earlier PRs for publishing).
  const { worktrees: leftWorktrees, branches: leftBranches } = earlierRunLeftovers(
    repoRoot,
    number,
  );
  earlier.branches = leftBranches;
  const leftovers = [...leftWorktrees, ...earlier.branches];
  if (force && leftovers.length) earlier.prs = openPrs(earlier.branches);

  if (leftovers.length && !force) {
    io.err(
      `an earlier run of #${number} left ${leftovers.join(", ")}; run again with --force to remove ${leftovers.length > 1 ? "them" : "it"}`,
    );
    throw new ExitError(1);
  }
  for (const dir of leftWorktrees) {
    run("git", ["worktree", "remove", "--force", dir]);
    io.err(`removed worktree ${dir}`);
  }
  for (const b of earlier.branches) {
    run("git", ["branch", "-D", b]);
    io.err(`removed branch ${b}`);
  }
  const base = run("git", ["rev-parse", "--short", BASE]).trim();
  try {
    run("git", ["worktree", "add", "-b", branch, worktree, BASE]);
  } catch (e) {
    endEarly(
      "RETRYABLE_FAILURE",
      [`could not create the worktree: ${String(e.stderr ?? e.message).trim()}`],
      "The station could not set up the worktree.",
    );
  }
  io.err(`worktree: ${worktree} (${branch} from ${BASE} @ ${base})`);
  if (bundle) {
    addToBundle(repoRoot, bundle, "branches", branch);
    addToBundle(repoRoot, bundle, "worktrees", recorded(worktree));
  }
  const installed = install(worktree, runDir);
  if (!installed.ok)
    endEarly(
      "RETRYABLE_FAILURE",
      [`\`${pm.bin} ${pm.install[0]}\` failed in the worktree`],
      `${pm.bin} ${pm.install[0]} failed:\n\n${installed.tail}`,
    );
  // The directory every sandboxed command may write to: its TMPDIR and its
  // XDG_CONFIG_HOME. It is outside the checkout: srt always denies writes to
  // .git/config and .git/hooks anywhere beneath the station's working
  // directory, so a test that runs `git init` in its TMPDIR fails there.
  const scratch = realpathSync(mkdtempSync(path.join(os.tmpdir(), `zymase-${number}-`)));
  const checkSettings = checkSandboxSettings({ home: os.homedir(), repoRoot, scratch, config });
  try {
    await startSandbox(checkSettings);
  } catch (e) {
    endEarly(
      "RETRYABLE_FAILURE",
      [`could not start the sandbox the station's checks run in: ${e.message}`],
      "The station runs its checks in a sandbox (scripts/lib/sandbox.mjs) and never outside one, and this machine could not start it, so no session ran.",
    );
  }

  // 3. The session, with the issue's images downloaded for it.
  const fetched = await downloadIssueImages(images, imagesDir);
  if (bundle && existsSync(imagesDir))
    writeFileSync(path.join(imagesDir, ".zymase-bundle"), `${bundle}\n`);
  writeIssue({ images: fetched });
  const note = imagesNote(fetched);
  if (note) prompt += `\n\n${note}`;
  let cost = 0;
  /** What is left of the run's budget, in USD. */
  const remaining = () => Number(budget) - cost;

  /** One session turn: a new session with the prompt, or a resumed one with a follow-up, capped at what is left of the budget. */
  async function session(text, resumeId) {
    const log = path.join(runDir, "session.jsonl");
    const result = await runSession({
      args: [...claudeArgs, "--max-budget-usd", remaining().toFixed(2)],
      prompt: text,
      cwd: worktree,
      log,
      resumeId,
      timeoutMs: SESSION_TIMEOUT_MS,
      onEvent: io.onEvent,
      err: io.err,
      signal: io.signal,
    });
    cost += result?.total_cost_usd ?? 0;
    return result;
  }

  /**
   * The worktree's uncommitted state: what `git status` lists, with the
   * changes to tracked files. A check that changes it fails.
   */
  const worktreeState = () =>
    `${git("status", "--porcelain", "--untracked-files=all")}\n${git("diff", "--no-ext-diff", "--no-textconv", "--binary", "HEAD")}`;

  /**
   * Runs one package-manager command (`pnpm <args>`) in the worktree, in the check sandbox, with the
   * writes its name allows (checkWriteRules()). It fails when it leaves the
   * worktree's tracked or untracked files changed.
   */
  const sandboxed = async (name, args) => {
    const before = worktreeState();
    const { stdout, ...check } = await checkCommand({
      name,
      cmd: pm.bin,
      args,
      cwd: worktree,
      logDir: runDir,
      scratch,
      signal: io.signal,
      filesystem: checkWriteRules({ name, worktree, scratch, config }),
    });
    if (worktreeState() === before) return check;
    const changed = git("status", "--porcelain", "--untracked-files=all").trim();
    return {
      ...check,
      ok: false,
      tail: `${check.tail}\n\nThe command left the worktree changed (\`git status\`):\n${changed || "(none left: the command undid the uncommitted changes)"}`,
    };
  };

  /** The station's own checks and the config's (bobnet's `check-config`), then the packet's Reproduction and Validation commands, each run in the worktree in the sandbox, one after another. */
  async function stationChecks() {
    const checks = [];
    for (const [name, args] of [
      ["lint", ["run", "lint"]],
      ["typecheck", ["run", "typecheck"]],
      ["test", ["run", "test"]],
      ...config.checks.map((c) => [c.name, c.args]),
      ...packetChecks.map((c) => [c.name, c.args]),
    ])
      checks.push(await sandboxed(name, args));
    return checks;
  }

  /** The operator steps the config's `operatorSteps` command lists as pending in the worktree (bobnet's `check-config --json`, such as `pnpm register-client <slug>`), read in the sandbox. None without that command. */
  async function pendingOperatorSteps() {
    if (!config.operatorSteps) return [];
    const r = await checkCommand({
      name: "operator-steps",
      cmd: config.operatorSteps.cmd,
      args: config.operatorSteps.args,
      cwd: worktree,
      logDir: runDir,
      scratch,
      signal: io.signal,
      filesystem: checkWriteRules({ name: "operator-steps", worktree, scratch, config }),
    });
    return operatorStepsFrom(r.stdout);
  }

  const git = (...a) => run("git", [...SAFE_GIT, ...a], worktree);
  /** A file's text at a commit, or null when it is absent there. */
  const fileAt = (commit, file) => {
    try {
      return git("show", `${commit}:${file}`);
    } catch {
      return null;
    }
  };
  /**
   * What the branch changed since it left the run's base (BASE). Renames are listed as a
   * deletion and an addition, so a file moved out of an escalating path counts
   * at its old path too.
   */
  const branchFacts = () => {
    const range = `${BASE}...HEAD`;
    const files = git("diff", "--no-ext-diff", "--no-renames", "--name-only", range)
      .split("\n")
      .filter(Boolean);
    const mergeBase = git("merge-base", BASE, "HEAD").trim();
    const packageJson =
      (/** @type {(before: string | null, after: string | null) => boolean} */ f) =>
      (/** @type {string} */ file) =>
        f(fileAt(mergeBase, file), fileAt("HEAD", file));
    const diff = git("diff", "--no-ext-diff", "--no-textconv", "--no-renames", "-U0", range);
    return {
      files,
      commits: git("log", "--format=%h %s", `${BASE}..HEAD`).split("\n").filter(Boolean),
      dirty: git("status", "--porcelain", "--no-renames", "--untracked-files=all")
        .split("\n")
        .filter(Boolean)
        .map((l) => l.slice(3)),
      escalating: escalatingChanges(files, {
        dependenciesChanged: packageJson((before, after) => dependenciesChanged(before, after, pm)),
        scriptsChanged: packageJson(scriptsChanged),
        configChanged: packageJson(configFieldsChanged),
        scope,
        weakened: weakenedTests(diffFacts(diff)),
        suppressed: suppressedLint(diffFacts(diff)),
        config,
        packageManager: pm,
      }),
    };
  };

  let result = await session(prompt);
  let claim = claimFrom(result);
  /** @type {import("./factory.mjs").Check[]} */
  let checks = [];
  for (let round = 0; claim?.state === "PR_READY"; round++) {
    io.err("the session claims PR_READY; running the station's checks");
    checks = await stationChecks();
    const failed = checks.filter((c) => !c.ok);
    if (!failed.length || round >= repairs || !result?.session_id) break;
    if (remaining() < 0.05) {
      io.err(`checks failed, and the run's $${budget} budget is spent; no repair round`);
      break;
    }
    io.err(`checks failed (${failed.map((c) => c.name).join(", ")}); repair round ${round + 1}`);
    result = await session(
      `The station ran its checks on your branch and these failed. Fix the cause (never by loosening a test), commit, and give your final answer again.\n\n${failed
        .map((c) => `## ${c.command}\n\n${c.tail}`)
        .join("\n\n")}`,
      result.session_id,
    );
    claim = claimFrom(result);
  }

  // 5. The state, from facts.
  const facts = branchFacts();
  const { state, reasons } = decide({
    claim,
    commits: facts.commits.length,
    checks,
    escalating: facts.escalating,
    dirty: facts.dirty,
  });
  finish({
    state,
    reasons,
    claim,
    checks,
    escalating: facts.escalating,
    files: facts.files,
    commits: facts.commits,
    cost,
    worktree,
    branch,
    operatorSteps: await pendingOperatorSteps(),
    skipped: checks.length ? skipped : [],
  });

  /**
   * 6. Writes the run's record and evidence, publishes them with --post, and ends the run (an ExitError with its exit code).
   * @param {{ state: string, reasons: string[], claim: any, checks: any[], escalating: any[], files: string[], commits: string[], cost: number, worktree: string | null, branch: string | null, operatorSteps?: string[], skipped?: { command: string, why: string }[] }} r
   * @returns {never}
   */
  function finish(r) {
    const withPr = r.commits.length > 0 && (r.state === "PR_READY" || r.state === "ESCALATE");
    // A PR_READY run's PR opens ready for review; an ESCALATE run's as a draft.
    const draft = r.state !== "PR_READY";
    const record = {
      issue,
      state: r.state,
      reasons: r.reasons,
      claim: r.claim,
      checks: r.checks,
      escalating: r.escalating,
      files: r.files,
      commits: r.commits,
      base: BASE,
      cost: r.cost,
      operatorSteps: r.operatorSteps ?? [],
      skipped: r.skipped ?? [],
    };
    progress.state = r.state;
    const body = evidence({ ...record, forPr: withPr, config });
    writeFileSync(path.join(runDir, "evidence.md"), body);
    writeFileSync(
      path.join(runDir, "result.json"),
      `${JSON.stringify({ ...record, bundle, branch: r.branch, worktree: r.worktree }, null, 2)}\n`,
    );
    io.out(`\n${r.state}: ${r.reasons.join("; ")}\nevidence: ${path.join(runDir, "evidence.md")}`);
    if (r.worktree) io.out(`worktree: ${r.worktree}`);

    const title = prTitle({ commits: r.commits, issueTitle: issue.title });
    // With --force and a PR to open: the earlier run's open PRs to close, whether
    // the new branch is already on origin, and the earlier remote branches to delete.
    const newBranch = r.branch ?? "";
    const supersedes = force && withPr ? earlier.prs : [];
    const onRemote =
      force && withPr && newBranch
        ? remoteBranches([...new Set([...earlier.branches, newBranch])])
        : [];
    const deleteBranches = onRemote.filter((b) => b !== newBranch);
    const forcePush = supersedes.length > 0 || onRemote.length > 0;
    if (!post) {
      if (withPr && r.worktree && r.branch) {
        io.out("to publish it:");
        io.out(
          publishCommand({
            worktree: r.worktree,
            branch: r.branch,
            repo: REPO,
            title,
            bodyFile: path.join(runDir, "evidence.md"),
            draft,
            base: baseBranch,
            ...(forcePush
              ? { force: true, supersedes: supersedes.map((p) => p.number), deleteBranches }
              : {}),
          }),
        );
      }
      throw new ExitError(0);
    }
    const label = `factory:${r.state.toLowerCase().replace(/_/g, "-")}`;
    run("gh", [
      "label",
      "create",
      label,
      "-R",
      REPO,
      "--force",
      "--color",
      r.state === "PR_READY" ? "0e8a16" : r.state === "ESCALATE" ? "d93f0b" : "c5def5",
    ]);
    run("gh", ["issue", "edit", String(number), "-R", REPO, "--add-label", label]);
    if (withPr && r.worktree && r.branch) {
      // GitHub opens no second PR from a head that has an open one, so the
      // earlier run's PRs are closed first.
      for (const pr of supersedes) {
        run("gh", ["pr", "close", String(pr.number), "-R", REPO, "--comment", SUPERSEDED_COMMENT]);
        io.err(`closed ${pr.url}`);
      }
      if (onRemote.includes(r.branch))
        // --force-with-lease compares with the remote-tracking branch.
        run("git", ["fetch", "origin", `+refs/heads/${r.branch}:refs/remotes/origin/${r.branch}`]);
      run(
        "git",
        [
          ...SAFE_GIT,
          "push",
          ...(forcePush ? ["--force-with-lease"] : []),
          "-u",
          "origin",
          r.branch,
        ],
        r.worktree,
      );
      const bodyFile = path.join(runDir, "evidence.md");
      const url = run(
        "gh",
        prCreateArgs({ repo: REPO, branch: r.branch, title, bodyFile, draft, base: baseBranch }),
        r.worktree,
      ).trim();
      progress.prUrl = url;
      run("gh", ["pr", "edit", url, "-R", REPO, "--add-label", label]);
      io.out(`${draft ? "draft PR" : "PR"}: ${url}`);
      const prNumber = Number(/\/pull\/(\d+)/.exec(url)?.[1]);
      if (bundle && prNumber) addToBundle(repoRoot, bundle, "prs", prNumber);
      for (const pr of supersedes)
        run("gh", [
          "pr",
          "comment",
          String(pr.number),
          "-R",
          REPO,
          "--body",
          `Superseded by ${url}`,
        ]);
      for (const b of deleteBranches) {
        run("git", [...SAFE_GIT, "push", "origin", "--delete", b], r.worktree);
        io.err(`deleted origin/${b}`);
      }
    } else {
      run("gh", [
        "issue",
        "comment",
        String(number),
        "-R",
        REPO,
        "--body-file",
        path.join(runDir, "evidence.md"),
      ]);
      io.out(`commented on ${issue.url}`);
    }
    throw new ExitError(0);
  }
}
