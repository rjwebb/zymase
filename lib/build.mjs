// @ts-check
/**
 * `zymase build`, the factory station: one GitHub issue in, one terminal state out.
 *
 * Before anything else it detects the repository's package manager from the
 * root package.json's packageManager field and its lockfile
 * (detectPackageManager() in scripts/lib/package-manager.mjs) and exits 1
 * when they disagree, when neither is there, or when the manager has no
 * entry in PACKAGE_MANAGERS. Every install, session tool, sandbox directory
 * and check command below comes from that entry (pnpm's, for bobnet).
 *
 *   1. Reads the issue, its comments and its task packet
 *      (.github/ISSUE_TEMPLATE/factory.yml). A closed issue, or one blocked by
 *      an open issue, is NO_OP; a packet with an empty or repeated section, or
 *      a Scope that names no path in backticks or one too broad to check
 *      (broadScopePaths() in scripts/lib/factory.mjs), is ESCALATE. No session
 *      runs for any of these.
 *      The run belongs to the issue's bundle (lib/bundle.mjs), found locally
 *      (localBundle()) or, once the run gets past this step, minted.
 *   2. Creates a worktree on a new branch, factory/<n>-<id8>-<slug>, from
 *      origin/main (.claude/worktrees/factory-<n>-<id8>, where <id8> is the
 *      bundle ID's first 8 hex characters), installs dependencies and
 *      starts the sandbox the station's checks run in (scripts/lib/sandbox.mjs);
 *      a machine that cannot sandbox ends the run as RETRYABLE_FAILURE before
 *      any session. An earlier run's worktree, or a local factory/<n>-… branch,
 *      stops the run with exit 1; with --force the station removes them first
 *      (discarding any uncommitted work in the worktree) and notes the earlier
 *      run's open PRs. Earlier records in .factory/runs/ stay.
 *   3. Runs one headless Claude Code session there with the station's rules
 *      appended to the system prompt, CLAUDE.md loaded as usual, its Bash
 *      sandbox on with no command exempt (sessionSettings()), and a fixed tool
 *      list: it may read the worktree, edit and write inside it, delete and
 *      rename tracked files, run pnpm's scripts and test tools, and commit; it
 *      may not push, call gh, remove untracked files, edit the worktree's
 *      .claude/, or read the operator's credentials. Its final answer is a claim in the shape of
 *      CLAIM_SCHEMA (scripts/lib/factory.mjs). Before it starts, the station
 *      downloads the images in the issue's body and comments (issueImages() in
 *      scripts/lib/factory.mjs: GitHub-hosted only, at most 10, 10 MB each)
 *      into the run's images/ directory, lists them at the end of the prompt,
 *      and passes that directory with --add-dir, so the session opens them
 *      with Read. A failed download only warns. The prompt carries the issue
 *      body's text, not the comments'.
 *   4. When it claims PR_READY, the station runs lint, typecheck, test and
 *      the checks .factory/config.json adds (bobnet's check-config) itself,
 *      and the pnpm test, lint,
 *      typecheck and check commands in backticks under the packet's
 *      Reproduction and Validation (packetCommands() in scripts/lib/factory.mjs),
 *      each in the sandbox, with none of the operator's credentials, and for at
 *      most CHECK_TIMEOUT_MS. Lint and the other read-only checks may write
 *      nothing but their scratch directory; the rest may also write build
 *      output in the worktree, and fail if they leave a tracked file changed
 *      (checkWriteRules() in scripts/lib/factory.mjs). A failure goes back to
 *      the same session for up to --repairs rounds, while the run's budget
 *      lasts.
 *   5. Decides the terminal state from facts the session does not control
 *      (decide() in scripts/lib/factory.mjs): commits on the branch, the
 *      station's checks, and whether deploy config,
 *      a migration, the app registry, CI, the station's scripts or agent
 *      settings, the lint, type or test configuration, the test harness, a
 *      package's dependencies or scripts, the tests themselves (a deleted test
 *      file, or an added skip or only), or a file outside the packet's Scope
 *      changed, or a lint suppression was added, which escalates. Renames
 *      count at both ends.
 *   6. Writes the evidence and the run's record to .factory/runs/<n>-<time>/
 *      (the issue and its image list in issue.json, the images in images/),
 *      stamped with the bundle ID and listed in the bundle's record (never on GitHub),
 *      and with --post publishes it: a draft PR for PR_READY and for an
 *      ESCALATE with commits, an issue comment otherwise, and a
 *      factory:<state> label on the issue. With --force and a PR to open, it
 *      closes the earlier run's open PRs first, pushes with
 *      --force-with-lease, comments the new PR's URL on each closed PR, and
 *      deletes the earlier run's remote branches that have other names.
 *      Without --post it prints the same steps as one shell line.
 *
 *   zymase build 123                  run, and report locally only
 *   zymase build 123 --post           run, then push and open the draft PR or comment
 *   zymase build 123 --dry-run        check the packet, list the images it would fetch, and
 *                                     print the session's prompt; run nothing
 *   zymase build 123 --force          remove the earlier run's worktree and branch, then run
 *   zymase build 123 --model opus     pass a model through to claude
 *   zymase build 123 --budget 10      the run's spending cap in USD, across every session turn (default 5)
 *   zymase build 123 --repairs 2      repair rounds after failed checks (default 1)
 *   zymase build --help               the overview and the options
 *
 * Packets are drafted, revised, checked and posted with `zymase draft`,
 * `zymase revise`, `zymase check` and `zymase post`. An unknown option, a
 * missing or extra argument, or an issue that is not a number exits 2 with a
 * message on stderr (bin/zymase.mjs parses them), before any gh call or worktree.
 *
 * Uses your Claude Code login and your gh login. The worktree is left in place
 * after the run for inspection; `git worktree remove` it when done.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { addToBundle, bundleForIssue, createBundle } from "./bundle.mjs";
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
  earlierBranches,
  earlierWorktrees,
  escalatingChanges,
  evidence,
  imagesNote,
  issueImages,
  loadConfig,
  operatorStepsFrom,
  packetCommands,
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
  suppressedLint,
  weakenedTests,
  worktreeName,
} from "./factory.mjs";
import { ExitError, exitCodeOf, terminalIo } from "./io.mjs";
import { downloadIssueImages } from "./issue-images.mjs";
import { detectPackageManager } from "./package-manager.mjs";
import { readDraft } from "./packet.mjs";
import { checkCommand, startSandbox } from "./sandbox.mjs";
import { runSession } from "./session.mjs";

const BASE = "origin/main";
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
 * @param {{ post?: boolean, dryRun?: boolean, force?: boolean, model?: string, budget: string, repairs: number }} opts
 * @param {import("./io.mjs").Io} [io]
 * @returns {Promise<number>}
 */
export async function build(number, opts, io = terminalIo()) {
  try {
    await buildRun(number, opts, io);
    return 0;
  } catch (e) {
    return exitCodeOf(e);
  }
}

/**
 * The run itself; it ends by throwing an ExitError with the exit code.
 * @param {number} number
 * @param {{ post?: boolean, dryRun?: boolean, force?: boolean, model?: string, budget: string, repairs: number }} opts
 * @param {import("./io.mjs").Io} io
 */
async function buildRun(number, opts, io) {
  const { post = false, dryRun = false, force = false, model = "", budget, repairs } = opts;

  // The repository worked on is the one the command runs in: its root, its station config
  // (.factory/config.json), its package manager, and its name on GitHub.
  // The root is found without git, as `zymase draft` finds it, so the package-manager check
  // below runs before any process call.
  const repoRoot = checkoutRoot(process.cwd());
  if (!repoRoot) {
    io.err(`zymase build: ${process.cwd()} is not in a git checkout`);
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

  /** Runs a command and returns its stdout; throws with its output on failure. */
  function run(cmd, cmdArgs, cwd = repoRoot) {
    return execFileSync(cmd, cmdArgs, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  }

  /**
   * The worktrees an earlier run of this issue left: `.claude/worktrees/factory-<n>`
   * (from before worktrees carried the bundle ID) and `factory-<n>-…`.
   */
  function leftoverWorktrees() {
    if (!existsSync(worktreesDir)) return [];
    return earlierWorktrees(number, readdirSync(worktreesDir)).map((name) =>
      path.join(worktreesDir, name),
    );
  }

  /**
   * The local branches an earlier run of this issue left: `factory/<n>-…`, and the branch checked out in each of its worktrees.
   * @param {string[]} worktrees
   */
  function leftoverBranches(worktrees) {
    const found = earlierBranches(
      number,
      run("git", ["branch", "--list", "--format=%(refname:short)"]).split("\n"),
    );
    for (const dir of worktrees) {
      try {
        const checkedOut = run("git", ["rev-parse", "--abbrev-ref", "HEAD"], dir).trim();
        if (checkedOut && checkedOut !== "HEAD" && !found.includes(checkedOut))
          found.push(checkedOut);
      } catch {
        // Not a working git checkout; `git worktree remove --force` still clears it.
      }
    }
    return found;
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
   * origin/main's lockfile, so it is not sandboxed; every later command that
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
  if (bundle && !dryRun) addToBundle(repoRoot, bundle, "runs", recorded(runDir));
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
  const scope = scopePaths(packet.Scope);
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
  const open = blockers(packet["Blocked by"], REPO).filter(
    (n) =>
      JSON.parse(run("gh", ["issue", "view", String(n), "-R", REPO, "--json", "state"])).state ===
      "OPEN",
  );
  if (open.length)
    endEarly(
      "NO_OP",
      [`blocked by open ${open.map((n) => `#${n}`).join(", ")}`],
      "Nothing done yet: an issue this one is blocked by is still open.",
    );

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

  // Past step 1: an issue with no bundle gets one, which the run's names carry
  // (--dry-run only says it would mint one).
  if (!bundle && !dryRun) {
    bundle = createBundle(repoRoot, { idea: { issue: number } }).id;
    writeIssue();
    addToBundle(repoRoot, bundle, "runs", recorded(runDir));
  }
  const worktree = path.join(worktreesDir, worktreeName(number, bundle));

  // 3's prompts, built before anything is created so --dry-run can print them.
  const branch = branchName(issue, bundle);
  const rules = `You are working alone as one station on a software factory line: no human will answer questions during this run. You work on one GitHub issue, written as a task packet, in a fresh git worktree of this repository on branch ${branch}, made from origin/main.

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
  ];

  // 2. The worktree. An earlier run's worktree or branches stop the run unless
  // --force, which removes them (and finds the earlier PRs for publishing).
  const leftWorktrees = leftoverWorktrees();
  earlier.branches = leftoverBranches(leftWorktrees);
  const leftovers = [...leftWorktrees, ...earlier.branches];
  if (force && leftovers.length) earlier.prs = openPrs(earlier.branches);

  if (dryRun) {
    const shown = claudeArgs.map((a) => (a === rules ? "<rules>" : /[ *{]/.test(a) ? `'${a}'` : a));
    const removal =
      force && leftovers.length
        ? `would remove: ${leftovers.join(", ")}\n${
            earlier.prs.length
              ? `with --post, would close: ${earlier.prs.map((p) => p.url).join(", ")}\n`
              : ""
          }`
        : "";
    const packetLines = [
      `scope: ${scope.join(", ")}`,
      ...packetChecks.map((c) => `will run: ${pm.bin} ${c.args.join(" ")}`),
      ...skipped.map((s) => `will not run: ${s.command} (${s.why})`),
      ...images.map((i) => `would fetch: ${i.url} (${i.source}${i.alt ? `; alt: ${i.alt}` : ""})`),
    ].join("\n");
    io.out(
      `bundle: ${bundle ?? "none yet; would mint a bundle"}\nbranch: ${branch}\npacket: complete\n${packetLines}\n${removal}\nclaude ${shown.join(" ")} <prompt>\n\n## rules\n\n${rules}\n\n## prompt\n\n${prompt}`,
    );
    throw new ExitError(0);
  }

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
  run("git", ["fetch", "origin", "main"]);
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
  // XDG_CONFIG_HOME.
  const scratch = path.join(runDir, "sandbox");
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
   * What the branch changed since it left origin/main. Renames are listed as a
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
        [
          "pr",
          "create",
          "-R",
          REPO,
          "--draft",
          "--base",
          "main",
          "--head",
          r.branch,
          "--title",
          title,
          "--body-file",
          bodyFile,
        ],
        r.worktree,
      ).trim();
      run("gh", ["pr", "edit", url, "-R", REPO, "--add-label", label]);
      io.out(`draft PR: ${url}`);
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
