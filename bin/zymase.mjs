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
 *   zymase ui [--port <n>] [--watch]   serve the local web app (lib/ui-server.mjs, ui/)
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
import { doctorCommand } from "../lib/doctor.mjs";
import { initCommand } from "../lib/init.mjs";
import { terminalIo } from "../lib/io.mjs";
import { partList } from "../lib/packet.mjs";
import { packetCommand } from "../lib/packet-command.mjs";

/**
 * Runs an idea, brainstorm, draft, revise, check or post at the terminal and ends the process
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
 * An issue number, as build's <issue> and --stack-on take it: a whole number above 0.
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
      "(.github/ISSUE_TEMPLATE/factory.yml), in one headless Claude Code session, and " +
      "`zymase idea`, `brainstorm`, `draft`, `revise`, `check` and `post` help write those packets. Ideas go " +
      "to .factory/ideas/ and drafts to .factory/packets/; nothing is posted to GitHub until `post` (or draft or revise with --post). An issue that holds several " +
      "independent changes is split into one packet per change (part n in <key>-<n>.md), and " +
      "`post` posts every part of a split after asking, or with --yes. `zymase ui` serves a " +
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
.factory/ideas/<key>.md, which brainstorm may make more detailed before it is
drafted), a draft (.factory/packets/<key>.md, made by draft) and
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
const modelOption = () => new Option("--model <name>", "the model to pass through to claude");
/** The claude CLI's --effort levels; commander refuses any other with exit 2. */
const effortOption = () =>
  new Option("--effort <level>", "the effort level to pass through to claude").choices([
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
    "Work goes from an idea to (optionally) a brainstormed idea (zymase brainstorm) to a draft " +
      "(zymase draft) to an issue labelled factory (zymase post). With a " +
      '"description" in quotes, write it to .factory/ideas/<slug>.md, start no ' +
      "session and call no gh, and print the next step, zymase draft .factory/ideas/<slug>.md " +
      "(or zymase brainstorm .factory/ideas/<slug>.md first, to work out the problem). " +
      "With none, list each local idea with its first line and its stage (idea, draft or " +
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
  .command("brainstorm")
  .summary("ask questions about an idea and write a more detailed one")
  .description(
    "An optional step between an idea and a draft: work out what the idea's problem actually " +
      "is. Given an idea file (.factory/ideas/<slug>.md) or a description in quotes (written to " +
      "its idea file first, as zymase idea does), one headless Claude Code session reads the " +
      "code for context and asks you questions about the problem, round by round: what it is, " +
      "when it happens, how often, how painful it is, who is affected, how it is dealt with " +
      "today, and what solution you propose. It asks about the problem, not about how to build " +
      "the change; that is zymase draft's job. When the conversation ends, the improved idea " +
      "replaces the idea file's text; draft it next with zymase draft .factory/ideas/<slug>.md.",
  )
  .addArgument(
    new Argument(
      "<target>",
      'an idea file (.factory/ideas/<slug>.md) or a "description"',
    ).argParser((value) => {
      if (!value.trim()) throw new InvalidArgumentError("The description is empty.");
      return value;
    }),
  )
  .addOption(modelOption())
  .addOption(effortOption())
  .addOption(budgetOption())
  .addOption(askOption())
  .addHelpText(
    "after",
    `
A target ending in .md must be an existing file directly in .factory/ideas/
(exit 1 otherwise). Any other target is a description: brainstorm writes it to
.factory/ideas/<slug>.md with a new bundle, as zymase idea does, and exits 1 if
that file exists. It takes no issue number and calls no gh.

The session runs on the current checkout with the same tools and settings as
draft's (see zymase draft --help), so your Claude Code hooks and project MCP
servers are off in it: it may read the code, the specs and the history, but not
edit, commit or call gh. When .factory/ideas/<slug>.images/ holds images, it may
read them too, and they are listed in its prompt. Its log is
.factory/ideas/<slug>.jsonl.

Each round the session answers with the idea as it understands it, under the
headings Problem, When it happens, How often, How painful, Who is affected, How it
is handled today, Proposed solution and Open questions, holding only what you said
or the code shows, and with up to five open questions about the biggest gaps. At a
terminal each question is asked in turn (Enter skips one), and the session is
resumed with your answers. There is no round limit: it goes on until you end it
with Ctrl-D or by leaving every answer in a round empty, or until the session has
nothing left to ask. Ctrl-D after some answers in a round sends those answers for
one last turn that writes the final idea. With --no-ask, or without a terminal,
there is one round and its questions are printed.

The improved idea replaces the idea file's text, keeping its bundle line, so the
idea's bundle and stage do not change. The original words are not kept in the
file or beside it: they survive only in the session log. A session that ends
without an idea exits 1 naming the log and leaves the file as it was. Then it
prints the file, the next step (zymase draft .factory/ideas/<slug>.md), the
sessions' total cost and time. --budget (per round), --model and --effort work as
for zymase draft.
${packageManagerHelp}`,
  )
  .action((target, opts) => runPacketCommand({ command: "brainstorm", target, comment: "", opts }));
program
  .command("draft")
  .summary("draft a packet from an issue number, an idea file or a description")
  .description(
    "Draft a packet: the step after an idea (zymase idea, then optionally zymase brainstorm) " +
      "and before zymase post. It drafts from an issue number (123 or #123), from an idea file " +
      "(.factory/ideas/<slug>.md, written by zymase idea; the draft is filed under the same " +
      "slug), or for a new issue from a description in quotes. One headless Claude Code session reads the code, specs and history, fills every " +
      "section, runs the Reproduction it proposes, and lists the decisions it guessed at as " +
      "questions. The draft goes to .factory/packets/<issue or slug>.md. At a terminal, each " +
      "question is asked in turn (Enter keeps the guess) and the session revises the draft with " +
      "the answers, for up to five rounds. When the issue holds changes that can each be merged " +
      "on its own, the session splits it into one packet per change: part 1 goes to <key>.md and " +
      "part n to <key>-<n>.md. At a terminal you are asked whether to keep the split (Enter keeps " +
      "it; a no merges the parts into one packet); with --no-ask the split is kept.",
  )
  .argument(
    "<target>",
    'an issue number (123 or #123), an idea file, or a "description" of a new issue',
  )
  .addOption(modelOption())
  .addOption(effortOption())
  .addOption(budgetOption())
  .option("--force", "overwrite an existing draft")
  .addOption(askOption())
  .option(
    "--post",
    "when drafting ends, post the draft as zymase post <draft> --yes would (every part of a split)",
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

A split never leaves later work to later issues: each part has its own Scope,
Reproduction and Validation, with part=<n> of=<total> in its marker. A part that
waits for another names it under Blocked by as #part-<n>, blockers first; elsewhere
a part may name any part, later ones included. For an existing issue, part 1
replaces the issue's text and the others' Found by say they were split from it.
The parts share the issue's images and one list of questions. At a terminal, draft
prints each part's file and title and the reason for the split before asking. A
split kept (with --no-ask, say) is merged later with
zymase revise <issue or key> "make this one packet". Question rounds and revise
send every part and write every part back, so a revise can split a draft too; when
an answer has fewer parts, the extra part files are deleted, except one whose
marker names an issue (it was posted): it is kept, its issue left as it is, and a
warning names both.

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

With --post, once the last question round ends, the draft is posted as
zymase post <draft> --yes posts it (see zymase post --help): every part is
linted, and with a required section empty nothing is posted, the draft is kept
and draft exits 1; otherwise each part opens an issue labelled factory (part 1
updates the draft's issue when it has one). draft then prints what post prints
and exits with post's exit code. Without --post nothing is posted.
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
      "the same rounds as draft's. Every part of a split draft is sent and written back; a part " +
      "that drops out is deleted, or kept with a warning if it was posted. A comment such as " +
      '"make this one packet" merges a split. A draft whose session cannot be resumed is drafted ' +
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
otherwise), and a missing draft exits 1 naming it. A later part of a split
(<key>-<n>.md) exits 1 too: revise its first part, <key>, which carries the session
log. The session resumed is the last one in that log. The revised parts join the
draft's bundle. --budget, --model, --effort and --no-ask work as for draft,
and the session has the same tools and settings as draft's (hooks and project
MCP servers off).
With --post, the revised draft is then posted as with draft --post: each part
whose marker names an issue updates it, and the others open new issues.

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
      "alone.",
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

Exit status: 1 when a required section is empty, else 0; warnings, the template's
included, do not change it.
${packageManagerHelp}`,
  )
  .action((target, opts) => runPacketCommand({ command: "check", target, comment: "", opts }));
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
      "part is posted. With --parts (such as --parts 1,3) post lints and posts only those parts " +
      "and leaves the others as drafts: a chosen part blocked by a part still a draft is posted " +
      "with a warning and keeps its #part-<n> until that part is posted, and posting a part " +
      "edits again every posted part that names it.",
  )
  .argument("<file>", "the draft file, such as .factory/packets/123.md")
  .option(
    "--yes",
    "post every part of a split without asking (required without a terminal on stdin and stdout)",
  )
  .addOption(
    new Option(
      "--parts <list>",
      "post only these parts of a split, such as 1,3; a number outside the split, or --parts on a draft that is not split, posts nothing",
    ).argParser((value) => {
      if (!partList(value))
        throw new InvalidArgumentError("Not a list of part numbers, such as 1,3.");
      return value;
    }),
  )
  .addHelpText(
    "after",
    `
post refuses a draft with an empty required section (see zymase check --help).
Updating an issue replaces its title and body (GitHub keeps the earlier text in the
edit history); every issue it opens or updates is labelled factory and its body,
each part of a split included, ends with a "Drafted with zymase" footer saying a
Claude Code session drafted it (added once, and only to the posted body, never to
the draft file). The draft's marker (with its bundle ID) is not posted.

A split: post reads and lints every part first, and names each part and section
that is empty. The question defaults to no (Enter answers no); --yes skips it and is
required when stdin or stdout is not a terminal. Each part whose marker names an
issue updates it, and each other opens a new issue, so posting a split again updates
its issues rather than opening more. Every #part-<n> becomes that part's issue
number, so zymase build's Blocked-by check sees real issues. A part whose new issue
number post cannot read is named in a warning, its draft is left with no issue, and
post exits 1. A draft that is not split is posted without a question.

--parts: post still reads every part but lints, lists and posts only the chosen
ones, so a part left as a draft may have empty required sections; the question
becomes "post <k> issues?". A chosen part blocked by a part neither chosen nor
posted is posted after a "! part 2 is blocked by part 1, which stays a draft" line,
and keeps #part-1 in its issue until part 1 is posted; that does not make the exit
status 1. Parts posted earlier fill in their #part-<n>, and posting a part edits
again every posted part whose draft names it. The web app's post jobs take the
same list as a parts option.

Exit status: 0 when posted or when you answer no; 1 when nothing is posted for an
empty section, a bad --parts, a split without --yes and without a terminal, or
when an issue number could not be read.
${packageManagerHelp}`,
  )
  .action((target, opts) => runPacketCommand({ command: "post", target, comment: "", opts }));
program
  .command("build")
  .summary("work one GitHub issue's task packet to a terminal state")
  .description(
    "The factory station: one GitHub issue in, one terminal state out. Reads the issue's task " +
      "packet, runs one headless Claude Code session in a worktree " +
      "(.claude/worktrees/factory-<issue>-<id8>), runs lint, typecheck, test and the packet's " +
      "Reproduction and Validation commands itself in a sandbox, checks the changed files " +
      "against the packet's Scope, and decides " +
      "PR_READY, NO_OP, ESCALATE or " +
      "RETRYABLE_FAILURE. The run's record goes to .factory/runs/.",
  )
  .addArgument(new Argument("<issue>", "the issue number").argParser(parseIssueNumber))
  .option(
    "--post",
    "push and open the PR (ready for review when PR_READY, a draft when ESCALATE), or comment on the issue, after the run",
  )
  .option(
    "--force",
    "remove this issue's earlier worktree and branch, and with --post close its earlier PR, before running",
  )
  .addOption(
    new Option(
      "--stack-on <issue>",
      "build on top of that issue's open factory PR: branch from its branch and open the PR against it (from main once that issue is closed)",
    ).argParser(parseIssueNumber),
  )
  .option("--model <m>", "the model to pass through to claude")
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

--budget caps the run's spend across the session and its repair rounds: each turn
gets what is left, and no repair round starts once it is spent. --effort is one of
low, medium, high, xhigh or max; anything else is refused (exit 2), and without it
claude's own default applies.

The worktree stays for inspection: git worktree remove
.claude/worktrees/factory-<n>-<id8> when done, or rerun the issue with --force
after revising its packet. Uses your Claude Code and gh logins.

--stack-on <issue> builds this issue on top of another issue's open factory PR,
such as an earlier part of the same bundle: the run branches from that PR's
factory/<issue>-… branch, checks only its own changes against it, and opens its
PR against that branch. Being Blocked by that issue then does not stop the run;
any other open blocker still does. When the issue has no open factory PR, or
more than one, the run ends NO_OP before any worktree; once the issue is closed,
the run branches from main as usual. GitHub retargets the PR to main when the
parent's branch is deleted on merge.

The issue number is the only argument: an unknown option, an extra word (zymase
build draft 123), a missing issue, a --budget or --repairs that is not a number,
or a --stack-on that is not an issue number or is the issue itself exits 2 with
a message, before anything runs.

Task packets are drafted, revised, checked and posted with zymase draft,
revise, check and post (zymase draft <issue>; see zymase --help).

Examples:
  zymase build 123                  run, and report locally only
  zymase build 123 --post           run, then push and open the PR (a draft unless PR_READY) or comment
  zymase build 123 --force --post   rerun over the earlier run's worktree, branch and PR
  zymase build 123 --budget 10      raise the run's spending cap to $10
  zymase build 12 --stack-on 11 --post
                                    build #12 on #11's open PR, and open its PR against #11's branch`,
  )
  // build ends the process as it always has, which also stops the sandbox it started.
  .action(async (issue, opts, cmd) => {
    if (opts.stackOn === issue)
      cmd.error(`error: option '--stack-on <issue>' cannot be the issue being built (#${issue})`);
    process.exit(await build(issue, opts));
  });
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

A bundle is an idea with everything made from it: its packets (one, or the parts of
a split), the issues they are posted as, their build runs and their PRs. Its ID, a
UUID, is minted when zymase makes the bundle's first artifact, and its record is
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
      "draft with no bundle ID in its marker takes its split's, its idea's " +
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
      "the packet's sections; that gh is signed in and names the repository; that claude is " +
      "on PATH; and that srt can start the sandbox the checks run in. Prints one line per " +
      "check, ✓ <name> or ✗ <name>: <detail> followed by what to do, and exits 1 when any " +
      "check fails (or outside a git checkout), 0 otherwise.",
  )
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
  claude                 claude is on PATH (looked up, not run)
  sandbox                srt can start the sandbox the station's checks run in

Output, on stdout, one line per check:
  ✓ <name>
  ✗ <name>: <what is wrong>
    <what to do>`,
  )
  .action(async () => {
    // The sandbox check leaves srt's handles behind, so end the process here.
    process.exit(await doctorCommand());
  });
program
  .command("ui")
  .summary("serve a local web app that runs these subcommands and answers their questions")
  .description(
    "Serve a local web app (lib/ui-server.mjs, ui/) that starts draft, revise, check, post and " +
      "build jobs in this process, streams their output and their Claude Code sessions, and " +
      "takes answers to draft's and revise's questions. It lists and edits the drafts in " +
      ".factory/packets/ and lists the runs in .factory/runs/. It listens on 127.0.0.1 only and " +
      "prints the URL to open. The job list is " +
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
  .action(async (opts) => {
    try {
      if (opts.watch) {
        const { watchUi } = await import("../lib/ui-watch.mjs");
        await watchUi({ port: opts.port });
        return;
      }
      const { startUi } = await import("../lib/ui-server.mjs");
      const { url } = await startUi({ port: opts.port });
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
