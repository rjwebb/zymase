#!/usr/bin/env node
// @ts-check
/**
 * Helps write the task packets `factory` works from
 * (.github/ISSUE_TEMPLATE/factory.yml).
 *
 *   packet draft 123                       draft a packet from issue #123
 *   packet draft "dead magic links show INVALID_TOKEN"
 *                                          draft one for a new issue from a description
 *   packet revise 123 "comment"            revise issue #123's draft with a comment
 *   packet check 123                       lint an issue's packet
 *   packet check <file>                    lint a draft file
 *   packet post <file>                     lint the draft, then write it to its issue,
 *                                          or open a new issue labelled factory; every
 *                                          part of a split, after asking (or --yes)
 *
 * `draft` runs one headless Claude Code session on this checkout that may
 * read the code, specs and history and run tests, but not edit, commit or
 * call gh. It fills every section, grounding Why in the code and the specs,
 * runs the Reproduction it proposes to see whether it fails, and lists the
 * decisions it guessed at as questions. The draft goes to
 * .factory/packets/<issue or slug>.md, for you to edit; nothing is posted
 * until `post`. At a terminal, `draft` then asks each question in turn
 * (Enter keeps the guess) and resumes the same session with the answers
 * and the draft file as it stands, which revises the draft and may ask
 * questions the answers open; this repeats until no new question is left,
 * every question is skipped, or after five rounds. Options for `draft`:
 * --model <name>, --budget <usd> (default 2, per round), --force to
 * overwrite an existing draft, --no-ask to print the questions instead.
 *
 * One packet is one pull request: when the issue holds changes that can each
 * be merged on its own, the session answers with several packets and a
 * reason for the split. Part 1 is written to <issue or slug>.md and part n to
 * <issue or slug>-<n>.md, each with `part=<n> of=<total>` in its marker
 * (scripts/lib/packet.mjs); a one-packet draft has neither. A part that waits
 * for another names it under Blocked by as `#part-<n>`, and blockers come
 * first; elsewhere a part may name any part, later ones included. At a
 * terminal, `draft` prints each part's file and title and the reason, and asks whether
 * to keep the split (Enter keeps it); a no resumes the session to merge the
 * parts into one packet. With --no-ask the split is kept, and
 * `packet revise <issue> "make this one packet"` merges it later.
 * Question rounds and `revise` send every part to the session and write
 * every part back. When an answer has fewer parts than before, the extra part
 * files are deleted, except one whose marker names an issue (it was posted):
 * that file is kept, its issue is left as it is, and a warning names both.
 *
 * For an issue, `draft` first downloads the images in its body and comments
 * (issueImages() in scripts/lib/factory.mjs: GitHub-hosted only, at most 10,
 * 10 MB each) into .factory/packets/<issue>.images/, lists them at the end of
 * the prompt, and passes that directory with --add-dir, so the session opens
 * them with Read; a failed download only warns. The prompt carries the issue
 * body's text, not the comments'. `revise` passes the same directory when it
 * exists. A draft from a description has no images.
 *
 * `revise` resumes an issue's drafting session, found in the draft's session
 * log .factory/packets/<issue>.jsonl, with your comment and the draft file
 * as it stands, so hand edits to the file are kept. The revised draft is
 * written back, and any questions the comment opens go through the same
 * rounds as `draft`'s. A draft whose session cannot be resumed is drafted
 * again with `draft --force`. `revise` takes --model, --budget and --no-ask.
 *
 * `check` and `post` report the packet's empty required sections (which make
 * the station escalate) and warnings about sections too vague to act on
 * alone; `post` refuses a packet with an empty required section. When `post`
 * opens an issue, it writes the issue's number into the draft's marker, so
 * posting the draft again updates that issue. Given any part of a split,
 * `post` reads and lints every part first and posts nothing if any part has
 * an empty required section. Otherwise it lists the issue each part will
 * update or open and asks before posting (default no); --yes skips the
 * question, and without a terminal on stdin and stdout it is required. The
 * parts are posted in order: part 1 to the draft's issue (or a new one), the
 * others as new issues, each with every `#part-<n>` replaced by that part's
 * issue number. A part that names a later part is edited again once every
 * part is posted, so that reference is filled in too. A draft that is not
 * split is posted without a question.
 *
 * `packet --help` lists the subcommands and `packet <subcommand>
 * --help` describes one; help wins wherever -h or --help appears. An unknown
 * option, a missing or extra argument, or a revise issue that is not a number
 * exits 2 with a message on stderr, before any gh call or session.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { Argument, Command, InvalidArgumentError, Option } from "commander";
import { checkoutRoot, imagesNote, issueImages, loadConfig, readPacket } from "../lib/factory.mjs";
import { downloadIssueImages } from "../lib/issue-images.mjs";
import { detectPackageManager } from "../lib/package-manager.mjs";
import {
  DRAFT_SCHEMA,
  firstPartPath,
  lastSessionId,
  lint,
  packetSessionTools,
  partPath,
  partRefProblems,
  partRefs,
  readDraft,
  renderDraft,
  resolveParts,
  withIssue,
} from "../lib/packet.mjs";
import { runSession } from "../lib/session.mjs";

/**
 * The parsed command line. Help exits 0 on stdout; a bad argument exits 2 on
 * stderr with a hint to run --help. Both happen inside parse(), before any gh
 * call, file read or session.
 * @type {{ command: string, target: string, comment: string, opts: { model?: string, budget: string, force?: boolean, ask: boolean, yes?: boolean } }}
 */
let parsed = { command: "", target: "", comment: "", opts: { budget: "2", ask: true } };
/** @param {string} value */
const parseBudget = (value) => {
  if (!value.trim() || !Number.isFinite(Number(value)))
    throw new InvalidArgumentError("Not a number of USD.");
  return value;
};
/** @param {string} value */
const parseIssue = (value) => {
  if (!/^#?\d+$/.test(value)) throw new InvalidArgumentError("Not an issue number.");
  return value;
};
/** @param {string} value */
const parseComment = (value) => {
  if (!value.trim()) throw new InvalidArgumentError("The comment is empty.");
  return value;
};
const program = new Command("packet")
  .description(
    "Draft, revise, check and post the task packets the factory command works from " +
      "(.github/ISSUE_TEMPLATE/factory.yml). Drafts go to .factory/packets/; " +
      "nothing is posted to GitHub until `post`. An issue that holds several independent " +
      "changes is split into one packet per change (part n in <key>-<n>.md), and `post` " +
      "posts every part of a split after asking, or with --yes.",
  )
  .usage("<subcommand> [options]")
  .helpCommand(false)
  .showHelpAfterError("(run with --help for usage)")
  .exitOverride((err) => process.exit(err.exitCode === 0 ? 0 : 2))
  .addHelpText(
    "after",
    "\nRun packet <subcommand> --help for a subcommand's arguments and options.",
  );
const modelOption = () => new Option("--model <name>", "the model to pass through to claude");
const budgetOption = () =>
  new Option("--budget <usd>", "the session's spending cap in USD, per round")
    .default("2")
    .argParser(parseBudget);
const askOption = () =>
  new Option("--no-ask", "print the questions instead of asking them at the terminal");
program
  .command("draft")
  .summary("draft a packet from an issue number or a description")
  .description(
    "Draft a packet from an issue number (123 or #123), or for a new issue from a description " +
      "in quotes. One headless Claude Code session reads the code, specs and history, fills every " +
      "section, runs the Reproduction it proposes, and lists the decisions it guessed at as " +
      "questions. The draft goes to .factory/packets/<issue or slug>.md. At a terminal, each " +
      "question is asked in turn (Enter keeps the guess) and the session revises the draft with " +
      "the answers, for up to five rounds. When the issue holds changes that can each be merged " +
      "on its own, the session splits it into one packet per change: part 1 goes to <key>.md and " +
      "part n to <key>-<n>.md. At a terminal you are asked whether to keep the split (Enter keeps " +
      "it; a no merges the parts into one packet); with --no-ask the split is kept.",
  )
  .argument("<target>", 'an issue number (123 or #123) or a "description" of a new issue')
  .addOption(modelOption())
  .addOption(budgetOption())
  .option("--force", "overwrite an existing draft")
  .addOption(askOption())
  .action((target, opts) => {
    parsed = { command: "draft", target, comment: "", opts };
  });
program
  .command("revise")
  .summary("revise an issue's draft with a comment")
  .description(
    "Revise an issue's draft with a comment. Resumes the issue's drafting session (its log is " +
      ".factory/packets/<issue>.jsonl) with the comment and the draft file as it stands, so hand " +
      "edits are kept, and writes the revised draft back. Questions the comment opens go through " +
      "the same rounds as draft's. Every part of a split draft is sent and written back; a part " +
      "that drops out is deleted, or kept with a warning if it was posted. A comment such as " +
      '"make this one packet" merges a split. A draft whose session cannot be resumed is drafted ' +
      "again with packet draft <issue> --force.",
  )
  .addArgument(new Argument("<issue>", "the issue number (123 or #123)").argParser(parseIssue))
  .addArgument(new Argument("<comment>", "the comment, in quotes").argParser(parseComment))
  .addOption(modelOption())
  .addOption(budgetOption())
  .addOption(askOption())
  .action((target, comment, opts) => {
    parsed = { command: "revise", target, comment: comment.trim(), opts };
  });
program
  .command("check")
  .summary("lint the packet of an issue number or a draft file")
  .description(
    "Lint the packet of an issue number or a draft file: report its empty required sections, " +
      "which make a factory run escalate, and warnings about sections too vague to act on alone.",
  )
  .argument("<target>", "an issue number (123 or #123) or a draft file")
  .action((target, opts) => {
    parsed = { command: "check", target, comment: "", opts };
  });
program
  .command("post")
  .summary("lint a draft, then write it to its issue or open a new issue labelled factory")
  .description(
    "Lint the draft, then write it to its issue, or open a new issue labelled factory and " +
      "write the new issue's number into the draft's marker, so posting again updates it. " +
      "A draft with an empty required section is not posted. Given any part of a split draft, " +
      "post lints every part and posts none if one has an empty required section; otherwise it " +
      "lists the issue each part will update or open and asks before posting. Part 1 goes to " +
      "the draft's issue and the others open new issues, in order, with each #part-<n> replaced " +
      "by that part's issue number; a part that names a later part is edited again once every " +
      "part is posted.",
  )
  .argument("<file>", "the draft file, such as .factory/packets/123.md")
  .option(
    "--yes",
    "post every part of a split without asking (required without a terminal on stdin and stdout)",
  )
  .action((target, opts) => {
    parsed = { command: "post", target, comment: "", opts };
  });
program.parse();
const { command, target, comment, opts } = parsed;

// The repository worked on is the checkout the command runs in, and its station config
// (.factory/config.json). Found without git, since `check` and `post` lint a draft with no
// process call before any gh call.
const repoRoot = checkoutRoot(process.cwd());
if (!repoRoot) {
  console.error(`packet: ${process.cwd()} is not in a git checkout`);
  process.exit(2);
}
const config = loadConfig(repoRoot);
// Every subcommand stops here, before any session, file write or gh call, in a repository
// whose package manager the station cannot tell or has no entry for.
const detected = detectPackageManager(repoRoot);
if (!detected.manager) {
  console.error(`packet: cannot tell the repository's package manager: ${detected.error}`);
  process.exit(1);
}
const packetsDir = path.join(repoRoot, ".factory", "packets");
/** The repository as `owner/name`, from gh, read once when a command first needs it. */
let repoName = "";
const repo = () => {
  repoName ||= JSON.parse(gh("repo", "view", "--json", "nameWithOwner")).nameWithOwner;
  return repoName;
};

const gh = (...a) =>
  execFileSync("gh", a, { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const isIssue = /^#?\d+$/.test(target);
const issueNumber = isIssue ? Number(target.replace("#", "")) : null;
const fetchIssue = (n) =>
  JSON.parse(
    gh("issue", "view", String(n), "-R", repo(), "--json", "number,title,body,url,comments"),
  );

/** @type {import("node:readline/promises").Interface | null} */
let rl = null;
/** @type {AsyncIterator<string> | null} */
let lines = null;
/** The next line typed at the terminal, or null when input has ended (Ctrl-D). */
async function nextLine() {
  if (!rl) {
    rl = createInterface({ input: process.stdin, output: process.stdout, terminal: false });
    lines = rl[Symbol.asyncIterator]();
  }
  const line = await /** @type {AsyncIterator<string>} */ (lines).next();
  return line.done ? null : String(line.value).trim();
}

/**
 * Asks each question at the terminal; an empty answer keeps the draft's
 * guess, and so does every question left when input ends (Ctrl-D).
 * @param {string[]} questions
 */
async function ask(questions) {
  console.log("\nquestions for you (Enter keeps the draft's guess, Ctrl-D skips the rest):");
  const answers = [];
  let ended = false;
  for (const [i, q] of questions.entries()) {
    let a = "";
    if (!ended) {
      process.stdout.write(`\n${i + 1}/${questions.length} ${q}\n> `);
      const line = await nextLine();
      ended = line === null;
      a = line ?? "";
    }
    answers.push({ q, a });
  }
  return answers;
}

/**
 * Asks a yes-or-no question at the terminal; an empty answer, or the end of
 * input, takes `fallback`.
 * @param {string} question
 * @param {boolean} fallback
 */
async function confirm(question, fallback) {
  process.stdout.write(`${question} ${fallback ? "[Y/n]" : "[y/N]"} `);
  const line = await nextLine();
  if (!line) return fallback;
  return /^y(es)?$/i.test(line);
}

/** Prints a lint result; returns false when a required section is empty. */
function report({ missing, warnings }) {
  for (const m of missing) console.log(`✗ "${m}" is empty: a factory run would escalate`);
  for (const w of warnings) console.log(`! ${w}`);
  if (!missing.length && !warnings.length) console.log("✓ the packet is complete");
  return missing.length === 0;
}

if (command === "check") {
  const body = isIssue
    ? (fetchIssue(issueNumber).body ?? "")
    : readDraft(readFileSync(target, "utf8")).body;
  const { packet, missing, repeated } = readPacket(body);
  process.exit(report(lint(packet, missing, repeated, config)) ? 0 : 1);
}

if (command === "post") {
  const head = readDraft(readFileSync(target, "utf8"));
  const first = firstPartPath(target, head.part);
  const files =
    head.of > 1 ? Array.from({ length: head.of }, (_, i) => partPath(first, i + 1)) : [target];
  const absent = files.filter((file) => !existsSync(file));
  if (absent.length) {
    for (const file of absent)
      console.error(`${file} does not exist, but ${target} names it as a part of its split`);
    console.error("not posted");
    process.exit(1);
  }
  // Every part is read and linted before anything is asked or posted.
  const drafts = files.map((file) => ({ file, ...readDraft(readFileSync(file, "utf8")) }));
  /** @type {string[]} */
  const problems = [];
  for (const d of drafts) {
    if (drafts.length > 1) console.log(`\n${d.file}`);
    if (!d.title) problems.push(`${d.file} has no "# Title" line`);
    if (!report(lint(d.packet, d.missing, d.repeated, config)))
      problems.push(`${d.file}: ${d.missing.map((m) => `"${m}"`).join(", ")} empty`);
    problems.push(...partRefProblems(d));
  }
  if (problems.length) {
    for (const p of problems) console.error(p);
    console.error(
      drafts.length > 1
        ? "not posted: no part is posted until every part is complete"
        : "not posted: fill the empty sections first",
    );
    process.exit(1);
  }
  if (drafts.length > 1) {
    console.log(`\n${target} is one of ${drafts.length} parts of a split; post writes them all:`);
    for (const d of drafts)
      console.log(
        `  ${d.part}. ${d.issue ? `update #${d.issue}` : "open a new issue"}: ${d.title} (${d.file})`,
      );
    if (!opts.yes) {
      if (!process.stdin.isTTY || !process.stdout.isTTY) {
        console.error("not posted: pass --yes to post a split without a terminal");
        process.exit(1);
      }
      const go = await confirm(`post ${drafts.length} issues?`, false);
      rl?.close();
      if (!go) {
        console.log("not posted");
        process.exit(0);
      }
    }
  }
  gh(
    "label",
    "create",
    "factory",
    "-R",
    repo(),
    "--force",
    "--color",
    "5319e7",
    "--description",
    "A task packet for factory",
  );
  /** @type {Map<number, number>} the issue number of each part posted so far */
  const numbers = new Map();
  /** @type {{ part: number, body: string, bodyFile: string }[]} the parts that name a later part */
  const forward = [];
  for (const d of drafts) {
    const bodyFile = `${d.file.replace(/\.md$/, "")}.body.md`;
    const body = resolveParts(d.body, numbers);
    writeFileSync(bodyFile, body);
    if (partRefs(body).length) forward.push({ part: d.part, body: d.body, bodyFile });
    if (d.issue) {
      gh(
        "issue",
        "edit",
        String(d.issue),
        "-R",
        repo(),
        "--title",
        d.title,
        "--body-file",
        bodyFile,
        "--add-label",
        "factory",
      );
      numbers.set(d.part, d.issue);
      console.log(
        `updated https://github.com/${repo()}/issues/${d.issue} (its earlier text is in the issue's edit history)`,
      );
    } else {
      const url = gh(
        "issue",
        "create",
        "-R",
        repo(),
        "--title",
        d.title,
        "--body-file",
        bodyFile,
        "--label",
        "factory",
      ).trim();
      const opened = Number(/\/issues\/(\d+)/.exec(url)?.[1]);
      if (opened) {
        numbers.set(d.part, opened);
        // Posting the draft again updates this issue rather than opening another.
        writeFileSync(d.file, withIssue(readFileSync(d.file, "utf8"), opened));
      } else {
        console.error(
          `! could not read the new issue's number from "${url}"; ${d.file} is unchanged`,
        );
      }
      console.log(`opened ${url}`);
    }
  }
  // A part that names a later part is edited again, now that every part has an issue.
  let unresolved = false;
  for (const f of forward) {
    const issue = numbers.get(f.part);
    const body = resolveParts(f.body, numbers);
    if (!issue || partRefs(body).length) {
      console.error(
        `! part ${f.part} names a part whose issue number could not be read; edit its issue by hand`,
      );
      unresolved = true;
    }
    if (!issue) continue;
    writeFileSync(f.bodyFile, body);
    gh("issue", "edit", String(issue), "-R", repo(), "--body-file", f.bodyFile);
    console.log(`filled in later parts' issues in https://github.com/${repo()}/issues/${issue}`);
  }
  process.exit(unresolved ? 1 : 0);
}

// draft and revise
/** @type {{ number: number, title: string, body: string, url: string, comments?: import("../lib/factory.mjs").IssueComment[] } | null} */
let issue = null;
/** @type {string} */
let draftPath;
/** @type {string | null} */
let resumeId = null;
if (command === "revise") {
  draftPath = path.join(packetsDir, `${issueNumber}.md`);
  if (!existsSync(draftPath)) {
    console.error(`${draftPath} does not exist; draft it first with packet draft ${issueNumber}`);
    process.exit(1);
  }
  const sessionLog = draftPath.replace(/\.md$/, ".jsonl");
  resumeId = existsSync(sessionLog) ? lastSessionId(readFileSync(sessionLog, "utf8")) : null;
  if (!resumeId) {
    console.error(
      `no drafting session to resume in ${sessionLog}; draft it again with packet draft ${issueNumber} --force`,
    );
    process.exit(1);
  }
} else {
  issue = isIssue ? fetchIssue(issueNumber) : null;
  const key = issue
    ? String(issue.number)
    : target
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .split("-")
        .slice(0, 6)
        .join("-");
  mkdirSync(packetsDir, { recursive: true });
  draftPath = path.join(packetsDir, `${key}.md`);
  if (existsSync(draftPath) && !opts.force) {
    console.error(`${draftPath} exists; edit it, or pass --force to draft it again`);
    process.exit(1);
  }
}

const template = readFileSync(path.join(repoRoot, ".github/ISSUE_TEMPLATE/factory.yml"), "utf8");
const rules = `You draft task packets: each a GitHub issue written so that a headless coding session (the factory command) can work it alone, and can stop without a change when it should. You do not fix anything. Read CLAUDE.md, the specs it names and the code before you write.

The packet's sections and what each must say are in this issue template:

${template}

For each section:
- What happens: keep the reporter's words where they are clear; describe behaviour from the user's or caller's side.
- Why: the cause, naming the file and the route or function, and the spec section (accounts/API.md or similar) that records the current behaviour. Read the code to find it; do not guess.
- Suggested fix: the code change, then the spec update when behaviour a spec records changes, and the e2e tests under e2e/tests/ that check that behaviour (find them with \`git grep\` on the route or the spec section's name).
- Scope: the files and directories the change may touch, each as a path from the repository root in backticks (a directory may end in \`/\`, and \`*\` works as in a glob). The station escalates a run that changes a file outside them, so include the spec, test and generated files the change will touch, the e2e tests among them.
  Code in an app often takes its types, schemas or components from the workspace packages under \`packages/\` that its \`package.json\` lists as \`workspace:*\`. For each app or package in Scope, read that list, and search each listed package's \`src/\` for every name, field, enum value, route or label the change renames, removes or changes. Search case-insensitively for the bare word too (for example \`project\`, not only \`/api/projects\`), since a package spells it as identifiers (\`projectId\`, \`ProjectSummarySchema\`, \`"project-renamed"\`). Add every package with a match to Scope, its tests included, and say in the Suggested fix what changes there. Check that each search ran: a zsh glob error such as \`no matches found\` means it did not, so quote globs (\`--include='*.ts'\`).
- Non-goals: what must not change, including nearby problems to leave alone. Operator steps (\`pnpm register-client\` for a new app) are left to the operator after the PR, before the merge: do not ask the session to run them, and do not make their being pending, or a failing \`operator-steps\` CI job, a reason to escalate.
- Reproduction: a command in backticks that fails on this checkout today, and what it shows. Run it and report what it did in "reproduced". If no existing test covers it, describe the test to write first and the command that runs it, and answer "not run". Chromium cannot launch here, so a pnpm e2e reproduction is "not run".
- Validation: the commands, in backticks, that prove it done beyond lint, typecheck and test. After the session claims PR_READY the station runs each \`pnpm\` test, lint, typecheck or check command in backticks under Reproduction and Validation (plain words, no quotes, pipes or <placeholders>), so they must pass once the change is made; \`pnpm e2e\` is left to CI.
- No-op rules: conditions (if …, when …) under which the session should stop without a change, such as the reproduction passing.
- Blocked by: only issues the description names as having to land first, and the other parts of a split this part waits for (as \`#part-<n>\`); otherwise empty.
- Found by: the reporter's provenance if given; otherwise say it was drafted with the packet command and from what.

The issue's images, from its body and its comments, are listed at the end of the prompt as files. Open each with the Read tool before you draft.

Where a section needs a product decision the description does not make, write your best reading in the section and add the decision to "questions". Do not invent requirements.

One packet is one pull request. Answer with the packets in "packets":
- When the issue holds changes that can each be merged on its own (separate bugs, separate apps, a refactor and the feature that uses it), split it into one packet per change, and say why in "split_reason". Prefer several small packets whenever the changes are independent. Keep one packet, with "split_reason" empty, when the changes cannot land separately.
- Never write a packet that covers only the first part of the work and leaves the rest to later issues: write each later part as a packet too. Each part is complete on its own, with its own Scope, Reproduction (run each one) and Validation, and its Non-goals name the other parts' changes.
- A part that has to wait for another part names it under Blocked by as \`#part-<n>\`, n being that part's place in "packets" counted from 1. Order the list so that blockers come first: under Blocked by a part names only earlier parts. Elsewhere a part may name any part of the split as \`#part-<n>\`. \`packet post\` replaces each \`#part-<n>\` with the issue that part is posted as.
- For an existing issue, part 1 replaces that issue's text, so make it the change closest to the issue's title; each other part is opened as a new issue, and its Found by says it was split from that issue (#<number>).
- "questions" are shared by all the parts. The owner confirms a split before it is kept, and may ask for one packet instead.`;

// The issue's images: downloaded for a draft of an issue, and passed again to revise.
const imagesDir = draftPath.replace(/\.md$/, ".images");
const images = issue
  ? await downloadIssueImages(issueImages(issue.body, issue.comments ?? []), imagesDir)
  : [];
const imagesShown = issue ? images.length > 0 : command === "revise" && existsSync(imagesDir);

const tools = packetSessionTools(imagesShown ? imagesDir : undefined, config);
const args = [
  "--print",
  "--output-format",
  "stream-json",
  "--verbose",
  "--max-turns",
  "60",
  "--max-budget-usd",
  opts.budget,
  "--allowedTools",
  ...tools.allowed,
  "--disallowedTools",
  ...tools.denied,
  // --add-dir takes several values, so it sits before an option that takes one.
  ...(imagesShown ? ["--add-dir", imagesDir] : []),
  "--json-schema",
  JSON.stringify(DRAFT_SCHEMA),
  "--append-system-prompt",
  rules,
  ...(opts.model ? ["--model", opts.model] : []),
];

const log = draftPath.replace(/\.md$/, ".jsonl");
const interactive = process.stdin.isTTY && process.stdout.isTTY && opts.ask;

/** The session's structured answer, or the last JSON block in its text. */
function answerFrom(r) {
  const isAnswer = (a) => Array.isArray(a?.packets) && a.packets.length > 0;
  if (isAnswer(r?.structured_output)) return r.structured_output;
  const text = typeof r?.result === "string" ? r.result : "";
  for (const m of [...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)\n```/g)].reverse()) {
    try {
      const parsed = JSON.parse(m[1]);
      if (isAnswer(parsed)) return parsed;
    } catch {
      // not JSON
    }
  }
  return null;
}

/** The issue the draft file's marker names. */
const markerIssue =
  command === "revise"
    ? (readDraft(readFileSync(draftPath, "utf8")).issue ?? issueNumber ?? undefined)
    : issue?.number;

/**
 * The draft's part files on disk, part 1 first: those part 1's marker counts,
 * and any further `<key>-<n>.md` that follow them.
 */
function draftFiles() {
  if (!existsSync(draftPath)) return [];
  const { of } = readDraft(readFileSync(draftPath, "utf8"));
  const files = [];
  for (let part = 1; part <= of || existsSync(partPath(draftPath, part)); part++)
    if (existsSync(partPath(draftPath, part))) files.push(partPath(draftPath, part));
  return files;
}

/** The draft's files as they stand now, for a prompt. */
function draftText() {
  const files = draftFiles();
  if (files.length === 1) return readFileSync(files[0], "utf8");
  return files
    .map(
      (file, i) =>
        `--- part ${i + 1} of ${files.length}: ${file} ---\n\n${readFileSync(file, "utf8")}`,
    )
    .join("\n\n");
}

/**
 * Writes each packet of the session's answer to its part file, keeping the
 * issue a part's file already names (it was posted). Of the files of parts
 * past the answer's last, deletes those not posted, and keeps and warns
 * about those that were, leaving their issues as they are.
 * @param {{ title: string, sections: Record<string, string> }[]} packets
 */
function writeDraft(packets) {
  const before = draftFiles();
  const of = packets.length;
  for (const [i, packet] of packets.entries()) {
    const file = partPath(draftPath, i + 1);
    const posted = existsSync(file) ? readDraft(readFileSync(file, "utf8")).issue : null;
    writeFileSync(
      file,
      renderDraft({
        title: packet.title,
        sections: packet.sections,
        issue: posted ?? (i === 0 ? markerIssue : null),
        part: i + 1,
        of,
      }),
    );
  }
  const kept = new Set(packets.map((_, i) => partPath(draftPath, i + 1)));
  for (const file of before) {
    if (kept.has(file)) continue;
    const posted = readDraft(readFileSync(file, "utf8")).issue;
    if (posted)
      console.log(
        `! ${file} was posted as #${posted} and is not a part of the revised draft; the file and the issue are left as they are`,
      );
    else unlinkSync(file);
  }
}

let result;
if (command === "revise") {
  const prompt = `The owner commented on the draft. Revise the draft so every packet follows this comment, and fold what it decides into the section it belongs to, so each packet reads on its own without this exchange.

Comment: ${comment}

The draft as it stands now, every part of it, which may hold the owner's own edits; keep them:

${draftText()}

Answer with every packet of the revised draft in the same shape as before. In "questions", list only decisions that this comment opens and that you cannot make. Rerun a Reproduction only if you changed it.`;
  console.error(`revising #${issueNumber} with your comment; session log ${log}`);
  result = await runSession({ args, prompt, cwd: repoRoot, log, resumeId: resumeId ?? undefined });
} else {
  const note = imagesNote(images);
  const seed = issue
    ? `Draft the task packets for GitHub issue #${issue.number}: ${issue.title}\n${issue.url}\n\n${issue.body ?? ""}${note ? `\n\n${note}` : ""}`
    : `Draft the task packets for a new issue described as:\n\n${target}`;
  console.error(
    `drafting ${issue ? `#${issue.number}` : `"${target}"`} on this checkout; session log ${log}`,
  );
  result = await runSession({ args, prompt: seed, cwd: repoRoot, log });
}
let cost = result?.total_cost_usd ?? 0;
const asked = new Set();
const rounds = 5;
/** The number of parts the owner agreed to split into, 0 before they have. */
let splitAgreed = 0;

for (let round = 1; ; round++) {
  const answer = answerFrom(result);
  if (!answer) {
    console.error(
      `the session ended without a draft${result?.subtype ? ` (${result.subtype})` : ""}; see ${log}${
        command === "revise" ? `, or draft it again with packet draft ${issueNumber} --force` : ""
      }`,
    );
    process.exit(1);
  }
  const packets = answer.packets;
  writeDraft(packets);
  for (const [i, packet] of packets.entries()) {
    const file = partPath(draftPath, i + 1);
    console.log(
      packets.length > 1
        ? `\npart ${i + 1} of ${packets.length}: ${file}\n  ${packet.title}`
        : `\ndraft: ${file}`,
    );
    console.log(`reproduction: ${packet.reproduced}`);
    if (packet.reproduction_output)
      console.log(
        packet.reproduction_output
          .trim()
          .split("\n")
          .slice(-15)
          .map((l) => `  ${l}`)
          .join("\n"),
      );
    if (packet.reproduced === "passes")
      console.log(
        "! the reproduction passes on this checkout: check the issue is still real before posting",
      );
  }

  const canResume = Boolean(interactive && round <= rounds && result?.session_id);
  if (packets.length > 1 && splitAgreed !== packets.length) {
    const what = markerIssue ? `#${markerIssue}` : "the issue";
    console.log(
      `\nthe session splits ${what} into ${packets.length} packets${answer.split_reason ? `: ${answer.split_reason}` : ""}`,
    );
    if (canResume && !(await confirm(`keep the ${packets.length} packets?`, true))) {
      console.error("\nmerging the parts into one packet");
      result = await runSession({
        args,
        prompt: `The owner wants one packet for this issue, not ${packets.length}. Merge the parts into one packet that covers all their changes, with one Scope, Reproduction and Validation, and answer with that one packet in "packets" and an empty "split_reason". Keep the owner's own edits in the draft as it stands now:

${draftText()}

In "questions", list only decisions the merge opens and that you cannot make.`,
        cwd: repoRoot,
        log,
        resumeId: result.session_id,
      });
      cost += result?.total_cost_usd ?? 0;
      continue;
    }
    splitAgreed = packets.length;
    if (!canResume)
      console.log(
        `the split is kept; for one packet instead, run packet revise ${markerIssue ?? "<issue>"} "make this one packet"`,
      );
  }

  const questions = (answer.questions ?? []).filter((q) => !asked.has(q));
  if (!questions.length) break;
  if (!canResume) {
    console.log("\nquestions for you (the draft holds a guess for each):");
    for (const q of questions) console.log(`  - ${q}`);
    break;
  }
  for (const q of questions) asked.add(q);
  const answers = await ask(questions);
  const given = answers.filter(({ a }) => a);
  if (!given.length) break;

  const followUp = `The owner answered your questions. Revise the draft so every packet follows these answers, and fold each decision into the section it belongs to, so each packet reads on its own without this exchange.

${answers.map(({ q, a }) => `Q: ${q}\nA: ${a || "(no answer: keep your guess)"}`).join("\n\n")}

The draft as it stands now, every part of it, which may hold the owner's own edits; keep them:

${draftText()}

Answer with every packet of the revised draft in the same shape as before. In "questions", list only decisions that these answers open and that you cannot make; do not repeat a question above, answered or not. Rerun a Reproduction only if you changed it.`;
  console.error("\nrevising the draft with your answers");
  result = await runSession({
    args,
    prompt: followUp,
    cwd: repoRoot,
    log,
    resumeId: result.session_id,
  });
  cost += result?.total_cost_usd ?? 0;
}
rl?.close();

for (const file of draftFiles()) {
  const read = readDraft(readFileSync(file, "utf8"));
  console.log(`\n${file}`);
  report(lint(read.packet, read.missing, read.repeated, config));
}
console.log(`\nedit the draft, then: packet post ${path.relative(process.cwd(), draftPath)}`);
console.log(`session cost (estimated at API prices): $${cost.toFixed(2)}`);
