#!/usr/bin/env node
// @ts-check
/**
 * The zymase command: one program with a subcommand for each job.
 *
 *   zymase init [--force]              write the issue template, a starter config and .gitignore entries (lib/init.mjs)
 *   zymase doctor                      check the repository and machine are ready (lib/doctor.mjs)
 *   zymase idea [description]        write an idea down, or list the ideas (lib/packet-command.mjs)
 *   zymase draft <target>              draft a task packet (lib/packet-command.mjs)
 *   zymase revise <target> <comment>   revise a draft (issue, draft file or key) with a comment
 *   zymase check <target>              lint an issue's packet or a draft file
 *   zymase post <file>                 write a draft to its issue, or open a new one
 *   zymase build <issue>               work an issue's packet to a terminal state (lib/build.mjs)
 *   zymase archive <target>            mark a bundle not planned, closing its issues (lib/archive.mjs)
 *   zymase unarchive <target>          clear a bundle's archived mark; its issues stay closed
 *   zymase backfill [--dry-run]        give earlier artifacts a bundle, import past work into the log (lib/backfill.mjs)
 *   zymase unsplit [--dry-run]         make each part of an old split its own bundle (lib/unsplit.mjs)
 *   zymase ui [--port <n>] [--allow-host <name>]... [--watch]
 *                                      serve the local web app (lib/ui-server.mjs, ui/)
 *
 * Each subcommand's user-facing behaviour (what it does, its options and
 * defaults, the files it writes, what it prints and its exit statuses) is in
 * its commander description, option descriptions and after-help text below,
 * so `zymase <subcommand> --help` shows it; how it does it is in comments on
 * the functions in lib/ that implement it.
 *
 * Each subcommand's action ends the process with the exit code the command
 * returns (packetCommand() and build() return it rather than exiting), so
 * the exit codes and the output are those of a command that owns the process.
 *
 * `zymase --help` lists the subcommands and `zymase <subcommand> --help`
 * describes one; help wins wherever -h or --help appears and exits 0 on
 * stdout. An unknown option, a missing or extra argument, an argument that is
 * not what it should be, a missing subcommand or an unknown one exits 2 with a
 * message on stderr, inside parsing, before any gh call, claude call, worktree
 * or file write.
 */
import { Argument, Command, InvalidArgumentError, Option } from "commander";
import { archiveCommand } from "../lib/archive.mjs";
import { backfillCommand } from "../lib/backfill.mjs";
import { build } from "../lib/build.mjs";
import { isBundleId } from "../lib/bundle.mjs";
import { MIN_CODEX_VERSION } from "../lib/codex.mjs";
import { doctorCommand } from "../lib/doctor.mjs";
import { initCommand } from "../lib/init.mjs";
import { terminalIo } from "../lib/io.mjs";
import { packetCommand } from "../lib/packet-command.mjs";
import { unsplitCommand } from "../lib/unsplit.mjs";

/**
 * Runs an idea, draft, revise, check or post at the terminal and ends the process
 * with the exit code it returns.
 * @param {Parameters<typeof packetCommand>[0]} parsed
 */
const runPacketCommand = async (parsed) => {
  const io = terminalIo();
  try {
    process.exitCode = await packetCommand(parsed, io);
  } finally {
    io.close?.();
  }
};

/**
 * An issue number, as build's <issue> takes it: a whole number above 0.
 * @param {string} value
 */
const parseIssueNumber = (value) => {
  if (!/^\d+$/.test(value) || !Number(value))
    throw new InvalidArgumentError("Not an issue number.");
  return Number(value);
};
/** @param {string} value */
const parseBudget = (value) => {
  if (!value.trim() || !Number.isFinite(Number(value)))
    throw new InvalidArgumentError("Not a number of USD.");
  return value;
};
/**
 * revise's target: an issue number (123 or #123), a draft file (a value ending in .md) or a
 * draft's key in the form draftKey() in lib/packet.mjs gives (some-idea).
 * @param {string} value
 */
const parseReviseTarget = (value) => {
  if (/^#?\d+$/.test(value) || value.endsWith(".md") || /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value))
    return value;
  throw new InvalidArgumentError("Not an issue number, draft file or draft key.");
};
/** @param {string} value */
const parseComment = (value) => {
  if (!value.trim()) throw new InvalidArgumentError("The comment is empty.");
  return value;
};

const program = new Command("zymase")
  .description(
    "A factory station. `zymase build` works one GitHub issue, written as a task packet " +
      "(.github/ISSUE_TEMPLATE/factory.yml), in one headless Claude Code (or Codex) session, and " +
      "`zymase idea`, `draft`, `revise`, `check` and `post` help write those packets. Ideas go " +
      "to .factory/ideas/ and drafts to .factory/packets/; nothing is posted to GitHub until `post` (or draft or revise with --post). An issue that holds several " +
      "separate ideas is drafted as several separate packets, each its own draft and bundle (<key>.md, " +
      "then <key>-<n>.md); one waiting for a sibling not posted yet names it as #draft-<key>, " +
      "which `post` fills in with the issue number. `zymase ui` serves a " +
      "local web app that runs the other subcommands, streams their output and takes answers " +
      "to their questions. `zymase init` writes the issue template and a starter station " +
      "config (.factory/config.json) into a repository, and `zymase doctor` checks that the " +
      "repository and this machine are ready for the station.",
  )
  .usage("<subcommand> [options]")
  .helpCommand(false)
  .showHelpAfterError("(run with --help for usage)")
  .exitOverride((err) => process.exit(err.exitCode === 0 ? 0 : 2))
  .addHelpText(
    "after",
    `
Run zymase <subcommand> --help for a subcommand's arguments and options.

Install it as a dev dependency of the repository it works on, at an exact version
(pnpm add --save-dev --save-exact @rjwebb/zymase), and run it as
pnpm exec zymase <subcommand> from anywhere in the checkout; no package script is
needed. Set a repository up with zymase init, then check it with zymase doctor.

Work goes through three stages: an idea (a GitHub issue, or a local idea file
.factory/ideas/<key>.md), a draft (.factory/packets/<key>.md, made by draft) and
posted (the draft written to GitHub by post as an issue labelled factory; the
draft's marker then names that issue, and posting again overwrites it). A bundle
is an idea with everything made from it: its packets, their issues, build runs
and PRs, recorded locally in .factory/bundles/<id>.json and never written to
GitHub (see zymase archive --help and zymase backfill --help).

Each action (an idea written, a draft or revise session, check, post, build,
archive, unarchive, backfill, and what zymase ui approves, stops, answers or
edits) is recorded with its time in .factory/log/actions.db, a local SQLite
database you can query with sqlite3, which no draft or build session may read.

-h or --help prints help wherever it appears and starts nothing. An unknown
option, a missing or extra argument, an argument that is not what it should be,
no subcommand or an unknown one exits 2 with a message on stderr, before any gh
call, session, worktree or file write.`,
  );
/**
 * The after-help text of idea, draft, revise, check and post: the package
 * manager check packetCommand() in lib/packet-command.mjs makes before anything
 * else, with detectPackageManager() in lib/package-manager.mjs.
 */
const packageManagerHelp = `
Before any session, file write or gh call it detects the repository's package
manager as zymase build does, and exits 1 with a message naming what it found when
package.json's packageManager field and the lockfile name different managers,
when there is more than one lockfile, when there is neither, when the manager has
no entry in PACKAGE_MANAGERS (lib/package-manager.mjs), or when the root
package.json is not valid JSON. It works on the checkout it runs in and reads the
same .factory/config.json as zymase build.`;
/**
 * What runs draft's, revise's and build's sessions, and what doctor looks for.
 * It has no commander default, since revise's depends on the draft's log
 * (lib/packet-command.mjs); the others' code applies claude.
 * @param {string} fallback the default, for the help
 */
const runnerOption = (fallback) =>
  new Option("--runner <name>", `what runs the session (default: ${fallback})`).choices([
    "claude",
    "codex",
  ]);
const modelOption = () => new Option("--model <name>", "the model to pass through to the runner");
/**
 * The claude CLI's --effort levels; commander refuses any other with exit 2.
 */
const effortOption = () =>
  new Option("--effort <level>", "the effort level to pass through to the runner").choices([
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
  ]);
const budgetOption = () =>
  new Option("--budget <usd>", "the session's spending cap in USD, per round")
    .default("10")
    .argParser(parseBudget);
const askOption = () =>
  new Option("--no-ask", "print the questions instead of asking them at the terminal");
program
  .command("idea")
  .summary("write an idea down, or list the ideas not yet drafted")
  .description(
    "Work goes from an idea to a draft (zymase draft) to an issue labelled factory " +
      '(zymase post). With a "description" in quotes, write it to .factory/ideas/<slug>.md, ' +
      "start no session and call no gh, and print the next step, zymase draft " +
      ".factory/ideas/<slug>.md. With none, list each local idea with its first line and its stage (idea, draft or " +
      "posted #<n>), leaving out those whose bundle is archived (zymase archive), then the repository's open GitHub issues that have no draft: no " +
      ".factory/packets/<n>.md and no factory label, since an issue labelled factory was " +
      "drafted and posted, maybe from another checkout. When gh fails, the local ideas are " +
      "listed alone.",
  )
  .addArgument(
    new Argument("[description]", "the idea, in quotes").argParser((value) => {
      if (!value.trim()) throw new InvalidArgumentError("The description is empty.");
      return value;
    }),
  )
  .option("--force", "write over an existing idea file, keeping its bundle ID")
  .addHelpText(
    "after",
    `
With a description, the key is the one a draft from that description would get:
the text lowercased, every run of characters other than letters and digits made a
-, cut to its first six words. The file holds the text, a blank line and the bundle
line <!-- zymase-bundle <id> -->; idea mints the bundle's ID, writes its record
.factory/bundles/<id>.json with idea { "file": ".factory/ideas/<key>.md" }, and
prints the file, the bundle's ID and the next step. If the file exists it exits 1,
unless --force is given; writing over an idea that has a bundle line keeps its ID.

An idea can carry images (screenshots, mockups) in .factory/ideas/<key>.images/:
PNG, JPEG, GIF or WebP files, at most 10 MB each and 10 per idea. There is no
option for them; put the files there yourself. They are references for the draft
and revise sessions only: post does not upload them, so the posted issue and the
zymase build session do not see them.

With no description, each local idea is listed as  <file>  [<stage>]  <first line>
(the bundle line is never the first line): idea while there is no
.factory/packets/<key>.md, draft while that draft's marker names no issue, and
posted #<n> once it does; an idea with no bundle ID, or whose record is missing, is
listed. Then the open issues with no draft, from one gh issue list --state open
--limit 200 call, each with its number, title and next step (zymase draft <n>).
Closed issues are not listed. When gh fails, it warns on stderr, lists the local
ideas alone and still exits 0.

Ideas and drafts are local, not meant to be committed: zymase init makes the
root .gitignore ignore .factory/ apart from config.json.
${packageManagerHelp}`,
  )
  .action((description, opts) =>
    runPacketCommand({ command: "idea", target: description ?? "", comment: "", opts }),
  );
program
  .command("draft")
  .summary("draft a packet from an issue number, an idea file or a description")
  .description(
    "Draft a packet: the step after an idea (zymase idea) " +
      "and before zymase post. It drafts from an issue number (123 or #123), from an idea file " +
      "(.factory/ideas/<slug>.md, written by zymase idea; the draft is filed under the same " +
      "slug), or for a new issue from a description in quotes. One headless Claude Code session (Codex's with --runner codex) reads the code, specs and history, fills every " +
      "section, runs the Reproduction it proposes, and lists the decisions it guessed at as " +
      "questions. The draft goes to .factory/packets/<issue or slug>.md. At a terminal, each " +
      "question is asked in turn (Enter keeps the guess) and the session revises the draft with " +
      "the answers, for up to five rounds. Every packet merges on its own and leaves main green; " +
      "only when the idea is really several ideas does the session answer with several packets, " +
      "each its own draft and bundle: the first goes to <key>.md and each other one to " +
      "<key>-<n>.md.",
  )
  .argument(
    "<target>",
    'an issue number (123 or #123), an idea file, or a "description" of a new issue',
  )
  .addOption(runnerOption("claude"))
  .addOption(modelOption())
  .addOption(effortOption())
  .addOption(budgetOption())
  .option("--force", "overwrite an existing draft")
  .addOption(askOption())
  .option(
    "--post",
    "when drafting ends, post each draft it wrote as zymase post <draft> would, in order",
  )
  .addHelpText(
    "after",
    `
The session runs on the current checkout. First zymase runs git fetch origin main
and, when the checkout is behind origin/main, warns with the number of commits and
points to git pull; when the fetch fails it warns and goes on. It never pulls or
changes the checkout. The session may read the code, the specs and the
history (git log, git show, git grep) and run tests with pnpm --filter <package>
test, pnpm --filter <package> exec vitest, pnpm exec vitest and pnpm run test; it
may not edit, commit or call gh. Its Read, Glob and Grep rules reach only the
checkout and the draft's images directory, never a .env, .env.local or
.env.production file or a denyRead path of the station config (*.example files
stay readable). It starts with the same reduced environment as zymase build's
and, as in zymase build, runs with your Claude Code hooks (from
~/.claude/settings.json and the project's settings) turned off and with no
project MCP servers.

--runner codex runs the session with codex exec instead. It needs codex on PATH,
signed in with codex login, at ${MIN_CODEX_VERSION} or later; an older one, or one whose version
cannot be read, exits 1 with no session. Its commands run in a read-only sandbox
with no network, under a Codex permission profile (a beta feature) that blocks
reads of the credentials under your home directory, the checkout's .env files, the
station config's denyRead paths and .factory/log/; a Reproduction that needs to
write or open a port is reported as not run. Your ~/.codex/config.toml is ignored.
Codex has no spending cap and reports no price: --budget is not applied (a line on
stderr says so), the cost line reads "session cost: not reported by codex", and the
bundle's draft cost adds 0. --model and --effort go to codex, which refuses a level
its model lacks. Question rounds resume the codex session.

The draft fills every section, with Why pointing at the code and the spec section;
its Suggested fix and Scope name the e2e tests that check the behaviour the change
touches, and for each app or package in Scope it adds every workspace:* package
it lists that uses a name the change renames or removes. Its Non-goals leave
operator steps to the operator after the PR, never a reason to escalate. It runs
the Reproduction it proposes and the outcome is printed.

Questions are one line each, a yes/no question or lettered (or numbered) choices,
(a) …, (b) …, naming the answer the draft assumes. An answer can be just yes or the
letter plus a comment that qualifies it (b, but keep the old flag for one release).
After each round the session is resumed with your answers and the draft file as it
stands, so your edits to it are kept; it folds the answers into the sections and
asks only questions they open, until none is left, you skip them all, or five
rounds have run. Then it prints the lint (see zymase check --help).

Several packets: each has its own Scope, Reproduction and Validation, and becomes
its own draft and bundle, revised, checked, posted and built on its own. The first
goes to <key>.md; each other one, a sibling, to <key>-<n>.md with the lowest free n
(2 and up), with a bundle of its own, a copy of the session log and a copy of the
images directory. A packet that waits for a sibling names it under Blocked by as
#draft-<key> (its file name without .md), or as #<issue> once that sibling names an
issue; post fills a #draft-<key> in when that draft is posted. For an existing
issue, the first packet replaces the issue's text and each other one opens a new
issue whose Found by names it. Draft prints each draft's file and title, then "the
session drafted <n> packets, each its own bundle". Question rounds send the drafts
it wrote and write each back; when an answer has fewer packets, the siblings this
draft made beyond it are deleted with their bundles, except one whose marker names
an issue (it was posted): it is kept, its issue left as it is, and a warning names
both.

Images: for an issue, draft downloads the images in its body and comments into
.factory/packets/<issue>.images/ (GitHub-hosted only, at most 10, 10 MB each; a
failed download only warns) and the session opens them with Read. For an idea file,
draft empties .factory/packets/<key>.images/ and copies the idea's
.factory/ideas/<key>.images/ into it (the first 10; one over 10 MB is skipped with a
warning), lists them at the end of the prompt ("The idea holds n images") and says
on stderr that they are references for drafting, not uploaded to GitHub; with no
idea images the directory is removed. A draft from a description has no images.

Given an existing .md file directly in .factory/ideas/, draft works from its text
without its bundle line and files the draft under the file's name; the idea file
is kept after drafting and posting. Any other target is an issue number or a
description. --budget, --model and --effort work as for zymase build, with
--budget per round.

With --post, once the last question round ends, each draft it wrote is posted in
order as zymase post <draft> posts it (see zymase post --help): a draft with a
required section empty is not posted and is kept; otherwise it opens an issue
labelled factory (the first updates the draft's issue when it has one). draft then
prints what post prints and exits with the highest of post's exit codes. Without
--post nothing is posted.
${packageManagerHelp}`,
  )
  .action((target, opts) => runPacketCommand({ command: "draft", target, comment: "", opts }));
program
  .command("revise")
  .summary("revise a draft with a comment")
  .description(
    "Revise a draft with a comment. The draft is named by its issue number, by its file " +
      "(.factory/packets/<key>.md) or by its key (<key>, the file name without .md), so a draft " +
      "for a new issue can be revised too. Resumes the draft's drafting session (its log is " +
      ".factory/packets/<key>.jsonl) with the comment and the draft file as it stands, so hand " +
      "edits are kept, and writes the revised draft back. Questions the comment opens go through " +
      "the same rounds as draft's. It works on the one draft named; when the comment asks for " +
      "a split, the other packets become new drafts, each its own bundle, as draft's do. A " +
      "draft whose session cannot be resumed is drafted " +
      "again with zymase draft --force (zymase draft <issue> --force for an issue's draft). " +
      "Like draft, it first runs git fetch origin main and warns when the checkout is behind " +
      "origin/main (update it with git pull) or when the fetch fails; it goes on either way.",
  )
  .addArgument(
    new Argument(
      "<target>",
      "the issue number (123 or #123), the draft file (.factory/packets/some-idea.md) or the draft's key (some-idea)",
    ).argParser(parseReviseTarget),
  )
  .addArgument(new Argument("<comment>", "the comment, in quotes").argParser(parseComment))
  .addOption(runnerOption("the runner of the draft's last session"))
  .addOption(modelOption())
  .addOption(effortOption())
  .addOption(budgetOption())
  .addOption(askOption())
  .option(
    "--post",
    "when revising ends, post the draft as zymase post <draft> --yes would, updating its issues (or opening them)",
  )
  .addHelpText(
    "after",
    `
A draft file must be directly in .factory/packets/ and not a .body.md (exit 1
otherwise), and a missing draft exits 1 naming it. Any draft can be revised,
a sibling (<key>-<n>.md) included: the session resumed is the last one in the
draft's own log, with --fork-session, so siblings whose logs began as copies of one
log never mix conversations. --budget, --model, --effort and --no-ask work as for
draft, and the session has the same tools and settings as draft's (hooks and
project MCP servers off).

--runner defaults to the runner of the last session in the draft's log. The session
is resumed only when that runner is claude and claude runs the revise. With codex
(which cannot fork a session), or when the runner changes, revise starts a new
session with your comment and the whole draft, and counts its cost from nothing.
A codex session has the same limits as draft --runner codex's: it cannot read your
credentials or the checkout's secrets, its sandbox is read-only, --budget is not
applied and no cost is reported (see zymase draft --help).

With --post, each draft revise wrote is then posted as with draft --post: one whose
marker names an issue updates it, and the others open new issues.

When the draft's images directory, .factory/packets/<key>.images/, holds images,
revise lets the session read it and lists every image file there at the end of its
prompt, asking it to open any it has not seen, so images added after drafting reach
it too. An issue's images there are the ones draft downloaded; revise does not
download them again. Images added to a draft by hand are references for its
sessions only, and post does not upload them.
${packageManagerHelp}`,
  )
  .action((target, comment, opts) =>
    runPacketCommand({ command: "revise", target, comment: comment.trim(), opts }),
  );
program
  .command("check")
  .summary("lint the packet of an issue number or a draft file")
  .description(
    "Lint the packet of an issue number or a draft file: report its empty required sections, " +
      "which make a zymase build run escalate, and warnings about sections too vague to act on " +
      "alone; then try the Suggested fix's removals and renames in a throwaway worktree of " +
      "origin/main and report each file outside Scope that stops type-checking.",
  )
  .argument("<target>", "an issue number (123 or #123) or a draft file")
  .addHelpText(
    "after",
    `
It prints ✗ for each empty required section and ! for each warning: a Why with no
file, a Scope with no path in backticks (which the station escalates without a
session), a Scope that names .github/, .claude/, .factory/ or a top-level directory
the station config's escalate names whole (a change there always escalates), a
Scope path any of the station's escalation rules matches, such as .gitignore,
CLAUDE.md, tsconfig.json or the lockfile, named with the rule's kind (a change
there always escalates too), a Scope that names a package.json (a change to its
scripts, bin, dependencies, eslintConfig or jest escalates), a
Reproduction or Validation with no command in backticks, Non-goals of "none",
No-op rules with no condition; also a section that appears more than once and a
Scope path that matches a file in every directory (both escalate without a
session). post lints the same way.

It also warns when the repository has no factory issue template,
.github/ISSUE_TEMPLATE/factory.yml (zymase init writes it), or when the template's
sections differ from the packet's: a section missing, extra or out of order, or
required when it should be optional or the reverse, each named (zymase init --force
rewrites it).

It prints ✗ for each #draft-<key> outside inline code and fenced code blocks that
names no draft .factory/packets/<key>.md, and for each #part-<n> left in the body
outside code, which names no draft. A placeholder inside code is text, not a
reference, and is not checked. For an issue, the issue body's #draft-<key>
references are checked against .factory/packets/ the same way.

Then, for a packet with no empty required section, no such placeholder and a
Scope that names a path, it type-checks the Suggested fix's removals and renames:
a Claude Code session (capped at --budget, default $1; claude's default model
unless --model) makes only the removals, renames and signature changes the
Suggested fix names in a throwaway worktree of origin/main under the temporary
directory, and the repository's typecheck script runs there in the station's
check sandbox. It prints ✗ <file>:<line> breaks when <name> changes, and is not
in Scope, with tsc's message below it, for each error in a file outside Scope
that main does not already have, and the session's cost. It never changes the
checkout and always removes its worktree. When origin/main has no typecheck
script, or the step cannot run, it prints a ! line instead. --no-type-check
skips it; post never runs it.

Exit status: 1 when a required section is empty, a #draft-<key> or #part-<n>
names no draft, or a file outside Scope stops type-checking once the Suggested
fix's removals and renames are made, else 0; warnings, the template's and a
type check that could not run included, do not change it.
${packageManagerHelp}`,
  )
  .option("--no-type-check", "skip type-checking the Suggested fix's removals and renames")
  .option("--budget <usd>", "the type-check session's cap in USD (default 1)", parseBudget)
  .option("--model <name>", "the type-check session's model (default: claude's default)")
  .action((target, opts) => runPacketCommand({ command: "check", target, comment: "", opts }));
program
  .command("post")
  .summary("lint a draft, then write it to its issue or open a new issue labelled factory")
  .description(
    "Lint the draft, then write it to its issue, or open a new issue labelled factory and " +
      "write the new issue's number into the draft's marker, so posting again updates it. " +
      "A draft with an empty required section, or one naming a draft that does not exist, is " +
      "not posted. Post posts the one draft named, without a question. Each #draft-<key> naming " +
      "a draft that is posted becomes #<issue>; once a draft opens an issue, every posted draft " +
      "that names it as #draft-<key> has its issue edited to fill the number in.",
  )
  .argument("<file>", "the draft file, such as .factory/packets/123.md")
  .option("--yes", "accepted and does nothing: post never asks")
  .addHelpText(
    "after",
    `
post refuses a draft with an empty required section (see zymase check --help).
Updating an issue replaces its title and body (GitHub keeps the earlier text in the
edit history); every issue it opens or updates is labelled factory and its body,
ends with a "Drafted with zymase" footer saying a Claude Code session, or a Codex
one (from the last session in the draft's log), drafted it (added once, and only to
the posted body, never to the draft file). The draft's marker (with its bundle ID)
is not posted.

Placeholders: a draft names a sibling draft that is not posted yet as
#draft-<key>, its file name in .factory/packets/ without .md. Each #draft-<key>
whose draft's marker names an issue is posted as #<issue>. A draft blocked by one
still a draft is posted after a "! <file> is blocked by <key>, which is not posted
yet; #draft-<key> stays in its issue until it is" line; that is not an error. Once
a draft opens an issue, each posted draft whose body names it as #draft-<key> is
written again with the number and its issue edited ("filled in #draft-<key> in
<url>"). A #draft-<key> naming no draft, or a #part-<n> left in the body, is
refused as zymase check refuses it. All of this applies only outside inline code
and fenced code blocks: a #draft-<key> or #part-<n> inside code is text, not a
reference, and is posted as written.

Exit status: 0 when posted; 1 when nothing is posted for an empty section or a
placeholder naming no draft, or when the new issue's number could not be read (the
draft is then left with no issue).
${packageManagerHelp}`,
  )
  .action((target, opts) => runPacketCommand({ command: "post", target, comment: "", opts }));
program
  .command("build")
  .summary("work one GitHub issue's task packet to a terminal state")
  .description(
    "The factory station: one GitHub issue in, one terminal state out. Reads the issue's task " +
      "packet, runs one headless Claude Code session (Codex's with --runner codex) in a worktree " +
      "(.claude/worktrees/factory-<issue>-<id8>), runs lint, typecheck, test and the packet's " +
      "Reproduction and Validation commands itself in a sandbox, checks the changed files " +
      "against the packet's Scope, and decides " +
      "PR_READY, NO_OP, ESCALATE or " +
      "RETRYABLE_FAILURE. The run's record goes to .factory/runs/.",
  )
  .addArgument(new Argument("<issue>", "the issue number").argParser(parseIssueNumber))
  .option(
    "--post",
    "push and open the PR (ready for review when PR_READY, a draft when ESCALATE) with the run's screenshots attached, or comment on the issue, after the run",
  )
  .option(
    "--force",
    "remove this issue's earlier worktree and branch, and with --post close its earlier PR, before running",
  )
  .addOption(runnerOption("claude"))
  .addOption(modelOption())
  .addOption(effortOption())
  .addOption(
    new Option("--budget <usd>", "the run's spending cap in USD, across every session turn")
      .default("5")
      .argParser(parseBudget),
  )
  .addOption(
    new Option("--repairs <n>", "repair rounds after failed checks")
      .default(1)
      .argParser((value) => {
        if (!/^\d+$/.test(value)) throw new InvalidArgumentError("Not a whole number.");
        return Number(value);
      }),
  )
  .addHelpText(
    "after",
    `
Without --post nothing leaves the machine, and a run with a PR to open prints one
shell command line, with every value quoted, that pushes the branch and opens the
PR with the same title --post uses: ready for review (not a draft, and not
auto-merged) for a PR_READY run, and a draft for an ESCALATE run, as --post opens
it. When --force found earlier open PRs or
remote branches, the line does what --post does with --force, in the same order,
joined by &&: gh pr close for each earlier PR, git push --force-with-lease, gh pr
create, and git push origin --delete for each earlier remote branch with another
name. How a run goes, step by step, is in the comments on build() in lib/build.mjs.

When the station config's screenshots paths match the branch's changed files, the
station runs its screenshots command as a check, lists the screenshots in the PR
description, and with --post attaches them to the PR (gh pr create --attach).
The printed publish line does not attach them; the run prints their directory
after it.

--budget caps the run's spend across the session and its repair rounds: each turn
gets what is left, and no repair round starts once it is spent. --effort is one of
low, medium, high, xhigh or max; anything else is refused (exit 2), and without it
the runner's own default applies.

--runner codex works the issue with codex exec instead of claude, which is then not
needed. It needs codex on PATH, signed in with codex login, at ${MIN_CODEX_VERSION} or later; with
an older one the run exits 1 when the session would start. zymase doctor --runner
codex checks for it. The station's own checks, Scope check, terminal states and PR
are the same. The session's commands write only the worktree and the temporary
directory, have no network at all, and run under a Codex permission profile (a beta
feature) that blocks reads of the credentials under your home directory, .env files,
the station config's denyRead paths and .factory/log/. So the session cannot commit,
and the station commits what it leaves in the worktree, with the session's message,
when it claims PR_READY or ESCALATE; and it cannot add a dependency, so a packet that
needs one ends ESCALATE. Codex has no spending cap and reports no price: --budget is
not applied (a line on stderr says so), and --repairs and a limit of two hours per
turn bound the run. --model and --effort go to codex, which refuses a level its model
lacks.

The worktree stays for inspection: git worktree remove
.claude/worktrees/factory-<n>-<id8> when done, or rerun the issue with --force
after revising its packet. Uses your Claude Code (or Codex) and gh logins.

A run whose packet's Blocked by names an open issue ends NO_OP before any
worktree, so an issue builds from main only once every issue it is blocked by
is closed.

The issue number is the only argument: an unknown option, an extra word (zymase
build draft 123), a missing issue, or a --budget or --repairs that is not a
number exits 2 with a message, before anything runs.

Task packets are drafted, revised, checked and posted with zymase draft,
revise, check and post (zymase draft <issue>; see zymase --help).

Examples:
  zymase build 123                  run, and report locally only
  zymase build 123 --post           run, then push and open the PR (a draft unless PR_READY) or comment
  zymase build 123 --force --post   rerun over the earlier run's worktree, branch and PR
  zymase build 123 --budget 10      raise the run's spending cap to $10
  zymase build 123 --runner codex   work the issue with Codex`,
  )
  // build ends the process as it always has, which also stops the sandbox it started.
  .action(async (issue, opts) => process.exit(await build(issue, opts)));
/**
 * archive's and unarchive's target: a bundle ID (a UUID) or an issue number (123 or #123).
 * @param {string} value
 */
const parseArchiveTarget = (value) => {
  if (/^#?\d+$/.test(value) && Number(value.replace("#", ""))) return value;
  if (isBundleId(value)) return value;
  throw new InvalidArgumentError("Not a bundle ID or an issue number.");
};
const archiveTarget = () =>
  new Argument("<target>", "a bundle ID, or an issue number (123 or #123)").argParser(
    parseArchiveTarget,
  );
program
  .command("archive")
  .summary("mark a bundle not planned, and close its issues as not planned")
  .description(
    "Archive a bundle: mark it not planned. The bundle is named by its ID or by an issue " +
      "number; an issue with no bundle yet is given one. Sets the record's archived field " +
      "(.factory/bundles/<id>.json) to the time, then closes every issue the bundle names, its " +
      'idea\'s issue and its issues, with gh issue close --reason "not planned". Nothing else ' +
      "goes to GitHub: its PRs are left alone, its issues get no comment or label, and no " +
      "bundle ID is written. No file, branch or worktree is deleted. zymase idea leaves out a " +
      "local idea whose bundle is archived. Exits 1 when there is no such bundle, or when an " +
      "issue could not be closed; the record stays archived, and archiving again closes the " +
      "issues still open.",
  )
  .addArgument(archiveTarget())
  .addHelpText(
    "after",
    `
It prints "archived bundle <id>", then "closed #<n> (not planned)" for each issue
closed; an issue already closed counts as done. A close that fails is printed on
stderr. No file, branch or worktree is deleted or moved.

A bundle is an idea with everything made from it: its packet, the issue it is
posted as, its build runs and their PRs. Its ID, a UUID, is minted when zymase makes the bundle's first artifact, and its record is
.factory/bundles/<id>.json (local, not meant to be committed). A GitHub issue
listed as an idea gets no ID until it is drafted, built or archived. Ideas, drafts
and runs made before bundle IDs have no record and cannot be archived until
zymase backfill gives them one.

Exit status: 0; 1 when there is no such bundle, outside a git checkout, or when an
issue could not be closed; 2 for a target that is neither a bundle ID nor an issue
number.`,
  )
  .action(async (target) => {
    process.exitCode = await archiveCommand(target, true);
  });
program
  .command("unarchive")
  .summary("clear a bundle's archived mark; its issues stay closed")
  .description(
    "Unarchive a bundle named by its ID or by an issue number: set the record's archived " +
      "field back to null. It calls no gh and does not reopen the issues archiving closed. " +
      "Exits 1 when there is no such bundle, an issue whose bundle has no record included.",
  )
  .addArgument(archiveTarget())
  .addHelpText(
    "after",
    `
It prints "unarchived bundle <id>". Exit status: 0; 1 when there is no such bundle
or outside a git checkout; 2 for a target that is neither a bundle ID nor an issue
number.`,
  )
  .action(async (target) => {
    process.exitCode = await archiveCommand(target, false);
  });
program
  .command("backfill")
  .summary("give earlier ideas, drafts and runs a bundle, and import past work into the log")
  .description(
    "Give every local artifact made before bundle IDs a bundle, once. A local idea with no " +
      "bundle line gets the bundle its draft or session log names, else a new one: its line " +
      "and a record (.factory/bundles/<id>.json). A " +
      "draft with no bundle ID in its marker is its own key and takes its idea's " +
      "(.factory/ideas/<key>.md), the one its session log's stamp names, or its issue's " +
      "bundle, else a new one whose idea is its issue (or null for a draft with no issue); " +
      "the ID is written into its marker, and the record lists the draft, its issue and its " +
      "session log (<key>.jsonl), which is stamped as drafting stamps it. A build run with no bundle is listed in its " +
      "issue's bundle, minted when there is none; its result.json is left as it is. Then it " +
      "imports past work into the action log (.factory/log/actions.db): bundle records' " +
      "created, archived and approved times and run directories' start times, and, marked " +
      "approximate, the file times of ideas, drafts, drafting session logs and result.json " +
      "files, each entry once. Nothing goes to GitHub, and running it again finds nothing " +
      "to do.",
  )
  .option("--dry-run", "say what it would stamp, list and import, and write nothing")
  .addHelpText(
    "after",
    `
Branches, worktrees, PRs and images are not looked for, and a
new record's created is the time of the backfill.

It prints a line for each artifact, "stamped <file> with bundle <id>" (or "listed"
for a run), with " (new)" when the bundle is new, or "zymase backfill: every idea,
draft, log and run has a bundle" when there is nothing to do, then "zymase
backfill: imported <n> entries of past work into the action log
(.factory/log/actions.db)". --dry-run prints the same lines with "would stamp" and
"would list", "zymase backfill: dry run, <n> changes; nothing written" and "zymase
backfill: would import <n> entries of past work into the action log", and writes
nothing. The log also imports past work once by itself, when the first command
after upgrading creates it.

Exit status: 0, or 1 outside a git checkout.`,
  )
  .action((opts) => {
    process.exitCode = backfillCommand({ dryRun: Boolean(opts.dryRun) });
  });
program
  .command("unsplit")
  .summary("make each part of an old split draft its own bundle, once")
  .description(
    "Migrate the splits drafted before each packet was its own bundle: for each group of " +
      "drafts whose markers carry part=<n> of=<total> (part 1 is <key>.md, part n " +
      "<key>-<n>.md), part 1 keeps the bundle and each later part gets a new one (idea null, " +
      "from the original's idea, archived copied). Its draft, issue, runs (with their branches " +
      "and worktrees), PRs and queued builds move to its record, its runs' result.json, " +
      "issue.json and images/.zymase-bundle name the new bundle, and it gets a copy of part " +
      "1's session log and images directory, each stamped with its bundle. Every marker loses " +
      "part= and of=, and every #part-<m> becomes #<issue> when part m is posted, else " +
      "#draft-<part m's key>. Run zymase backfill first. Nothing goes to GitHub, and running it " +
      "again finds nothing to do.",
  )
  .option("--dry-run", "say what it would change, and write nothing")
  .addHelpText(
    "after",
    `
A group with a part that has no bundle ID is skipped with "skipped <key>: run
zymase backfill first". A run, PR, branch or worktree that matches no part stays in
the original record and is printed as "left <item> in bundle <id>". Issues on
GitHub are not edited: a #part-<m> left in one is filled in when that part is
posted.

It prints a line for each change and ends with "zymase unsplit: <n> splits made
into <m> bundles", or "zymase unsplit: no split bundles" when there is nothing to
do. --dry-run prints each change as "would …" (such as "would make bundle"),
ends with "zymase unsplit: dry run, <n> changes; nothing written", and writes
nothing. A run that is not a dry run records unsplit in the action log.

Exit status: 0, or 1 outside a git checkout.`,
  )
  .action((opts) => {
    process.exitCode = unsplitCommand({ dryRun: Boolean(opts.dryRun) });
  });
program
  .command("init")
  .summary("write the factory issue template and a starter station config")
  .description(
    "Set up the checkout this runs in for the station: write the factory issue template " +
      "(.github/ISSUE_TEMPLATE/factory.yml), made from the packet's sections, and a starter " +
      "station config (.factory/config.json) with every field at its default, and add " +
      "lines to .gitignore that ignore .factory/ except .factory/config.json. " +
      "A file that exists is left as it is unless --force is given. Prints one line per file. Needs no " +
      "package manager and calls no git or gh; exits 1 outside a git checkout.",
  )
  .option("--force", "overwrite the files that exist")
  .addHelpText(
    "after",
    `
Files:
  .github/ISSUE_TEMPLATE/factory.yml   the factory issue template
  .factory/config.json                 the starter station config, every field at its
                                       default (see the comments on DEFAULT_CONFIG in
                                       lib/factory.mjs)
Each prints "wrote <file>", or, when it exists and --force is not given,
"left <file>: it exists; --force overwrites it".

.gitignore: zymase's local files (drafts, ideas, run and bundle records, and any
directory added later) live under .factory/, so the root .gitignore (made if
needed) ignores all of it except the station config, with these two lines:
  .factory/*
  !.factory/config.json
Each line it lacks (a leading / does not matter) is added under a
"# zymase's local files" line, printing "added … to .gitignore". A .factory or
.factory/ line already covers them, so nothing is added. A per-directory list
(.factory/packets/ and so on) does not: the two lines are added alongside it,
and no existing line is removed or changed. With nothing to add it prints
"left .gitignore: it ignores zymase's local files".

Exit status: 0, or 1 outside a git checkout.`,
  )
  .action((opts) => {
    process.exitCode = initCommand({ force: Boolean(opts.force) });
  });
program
  .command("doctor")
  .summary("check that the repository and this machine are ready for the station")
  .description(
    "Check, before a zymase build run finds out partway through, that the checkout this " +
      "runs in has root lint, typecheck and test scripts, a package manager the station " +
      "supports, a valid .factory/config.json (or none), and the factory issue template with " +
      "the packet's sections; that gh is signed in and names the repository; that claude (codex " +
      "with --runner codex) is on PATH; and that srt can start the sandbox the checks run in. Prints one line per " +
      "check, ✓ <name> or ✗ <name>: <detail> followed by what to do, and exits 1 when any " +
      "check fails (or outside a git checkout), 0 otherwise.",
  )
  .addOption(runnerOption("claude"))
  .addHelpText(
    "after",
    `
Checks, in order:
  package.json scripts   the root package.json has lint, typecheck and test scripts
  package manager        the package manager is one zymase build can tell and supports
  station config         .factory/config.json is valid (a missing one passes, as the
                         defaults)
  issue template         .github/ISSUE_TEMPLATE/factory.yml exists, with the packet's
                         sections in order and their required flags
  gh                     gh auth status passes and gh repo view names the repository
  claude                 claude is on PATH (looked up, not run); with --runner codex
                         this check is codex, for builds with zymase build --runner
                         codex, and claude is not looked for. The version codex
                         needs, ${MIN_CODEX_VERSION} or later, is checked when a session starts
  sandbox                srt can start the sandbox the station's checks run in

Output, on stdout, one line per check:
  ✓ <name>
  ✗ <name>: <what is wrong>
    <what to do>`,
  )
  .action(async (opts) => {
    // The sandbox check leaves srt's handles behind, so end the process here.
    process.exit(await doctorCommand({}, opts.runner));
  });
program
  .command("ui")
  .summary("serve a local web app that runs these subcommands and answers their questions")
  .description(
    "Serve a local web app (lib/ui-server.mjs, ui/) that starts draft, revise, check, post and " +
      "build jobs in this process, streams their output and their Claude Code sessions, and " +
      "takes answers to draft's and revise's questions. It lists and edits the drafts in " +
      ".factory/packets/ and lists the runs in .factory/runs/. It listens on 127.0.0.1 only and " +
      "prints the URL to open; --allow-host lets a reverse proxy on this machine, such as " +
      "`tailscale serve`, reach it under another hostname. The job list is " +
      "kept in memory and goes when the server stops. It keeps a copy of the open issues and " +
      "factory/ PRs in memory, in sync through `gh webhook forward`, which needs the gh-webhook " +
      "extension (gh extension install cli/gh-webhook) and admin rights on the repository, " +
      "one forwarder per repository, started again when its connection drops; without it the copy is fetched on first use, after post " +
      "and build jobs and on Refresh.",
  )
  .addOption(
    new Option("--port <n>", "the port to listen on; a free one if it is taken")
      .default(4747)
      .argParser((value) => {
        if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 65535)
          throw new InvalidArgumentError("Not a port number.");
        return Number(value);
      }),
  )
  .option(
    "--watch",
    "restart on new commits in the zymase checkout this runs from (a git pull, say): " +
      "install if package.json or the lockfile changed, rebuild the web app, and restart once no job is " +
      "running or waiting, on the same port",
  )
  .addOption(
    new Option(
      "--allow-host <name>",
      "also accept requests whose Host is this exact name, with or without a port; for " +
        "`tailscale serve --bg <port>` on this machine (repeatable). The server still listens " +
        "on 127.0.0.1 only. The name must not be one exposed publicly (by `tailscale funnel`, say)",
    )
      .default([], "none")
      .argParser((value, /** @type {string[]} */ previous) => {
        const name = value.toLowerCase();
        if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(name))
          throw new InvalidArgumentError("Not a hostname.");
        return [...previous, name];
      }),
  )
  .action(async (opts) => {
    try {
      if (opts.watch) {
        const { watchUi } = await import("../lib/ui-watch.mjs");
        await watchUi({ port: opts.port, allowHosts: opts.allowHost });
        return;
      }
      const { startUi } = await import("../lib/ui-server.mjs");
      const { url } = await startUi({ port: opts.port, allowHosts: opts.allowHost });
      // Under --watch, the supervisor prints the URL itself.
      if (!process.env.ZYMASE_UI_SUPERVISED) console.log(`zymase ui: open ${url}\n(Ctrl-C stops)`);
    } catch (e) {
      console.error(`zymase ui: ${e instanceof Error ? e.message : e}`);
      process.exit(1);
    }
  });

// Without a subcommand, or with one zymase does not have, the program's own
// action reports it. Set after the subcommands, which copy the program's
// settings when they are made, so they still reject extra arguments.
program.allowExcessArguments().action(() => {
  const [first] = program.args;
  program.error(first ? `error: unknown command '${first}'` : "error: missing subcommand", {
    code: first ? "commander.unknownCommand" : "commander.missingArgument",
  });
});

await program.parseAsync();
