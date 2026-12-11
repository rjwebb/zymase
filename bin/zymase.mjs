#!/usr/bin/env node
// @ts-check
/**
 * The zymase command: one program with a subcommand for each job.
 *
 *   zymase init [--force]              write the issue template and a starter config (lib/init.mjs)
 *   zymase doctor                      check the repository and machine are ready (lib/doctor.mjs)
 *   zymase idea [description]        write an idea down, or list the ideas (lib/packet-command.mjs)
 *   zymase draft <target>              draft a task packet (lib/packet-command.mjs)
 *   zymase revise <target> <comment>   revise a draft (issue, draft file or key) with a comment
 *   zymase check <target>              lint an issue's packet or a draft file
 *   zymase post <file>                 write a draft to its issue, or open a new one
 *   zymase build <issue>               work an issue's packet to a terminal state (lib/build.mjs)
 *   zymase archive <target>            mark a bundle not planned, closing its issues (lib/archive.mjs)
 *   zymase unarchive <target>          clear a bundle's archived mark; its issues stay closed
 *   zymase ui [--port <n>] [--watch]   serve the local web app (lib/ui-server.mjs, ui/)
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
      "`zymase idea`, `draft`, `revise`, `check` and `post` help write those packets. Ideas go " +
      "to .factory/ideas/ and drafts to .factory/packets/; nothing is posted to GitHub until `post`. An issue that holds several " +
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

Install it as a dev dependency of the repository it works on, at an exact
version, and run it as pnpm exec zymase <subcommand> from anywhere in the
checkout (no package script is needed):
  pnpm add --save-dev --save-exact @rjwebb/zymase
  pnpm exec zymase init      # the issue template and a starter .factory/config.json
  pnpm exec zymase doctor    # check the repository and this machine are ready

Work goes through three stages: an idea (a GitHub issue, or a local idea file
.factory/ideas/<key>.md), a draft (a packet in .factory/packets/, made by
draft), and posted (the draft written to GitHub by post as an issue labelled
factory; posting it again overwrites that issue). A bundle is an idea with
everything made from it: its packets, their issues, build runs and PRs.

Examples:
  zymase idea "add a dark mode"       write an idea down: .factory/ideas/add-a-dark-mode.md
  zymase idea                         list the ideas, local and on GitHub
                                      (not those whose bundle is archived)
  zymase draft 123                    a packet for issue #123
  zymase draft .factory/ideas/add-a-dark-mode.md   one from an idea file
  zymase draft "dead magic links show INVALID_TOKEN"   one for a new issue
  zymase revise 123 "comment"         revise issue #123's draft with a comment
  zymase revise some-idea "comment"   or a draft with no issue, by its key
                                      (or its file, .factory/packets/some-idea.md)
  zymase check 123                    or a draft file: lint a packet
  zymase post .factory/packets/123.md write it to its issue, or open a new one
                                      (every part, after asking, if it is split)
  zymase build 123                    work issue #123 to a terminal state
  zymase archive 123                  or a bundle ID: mark it not planned,
                                      closing its issues as not planned
  zymase unarchive 123                clear the mark; the issues stay closed
  zymase backfill --dry-run           what giving older artifacts bundles would do
  zymase backfill                     do it, once
  zymase draft --help                 one subcommand's arguments and options

-h or --help prints help wherever it appears, and starts nothing. An unknown
option, a missing or extra argument, an argument that is not what it should
be, a missing subcommand or an unknown one exits 2 with a message, before any
gh call, session or file write.

idea, draft, revise, check, post and build detect the repository's package
manager from the root package.json's packageManager field and its lockfile
(pnpm is the only one supported), and exit 1 with a message naming what they
found, before any session, file write or gh call, when the field and the
lockfile name different managers, when there is more than one lockfile or
neither, or when the manager is not supported.

0.2.0 replaced the factory and packet commands of 0.1.0 with zymase, with no
alias: packet draft|revise|check|post is zymase draft|revise|check|post, and
factory is zymase build (see CHANGELOG.md).`,
  );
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
    .default("2")
    .argParser(parseBudget);
const askOption = () =>
  new Option("--no-ask", "print the questions instead of asking them at the terminal");
program
  .command("idea")
  .summary("write an idea down, or list the ideas not yet drafted")
  .description(
    "Work goes from an idea to a draft (zymase draft) to an issue labelled factory (zymase " +
      'post). With a "description" in quotes, write it to .factory/ideas/<slug>.md, start no ' +
      "session and call no gh, and print the next step, zymase draft .factory/ideas/<slug>.md. " +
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
  .option("--force", "write over an existing idea file; an idea with a bundle line keeps its ID")
  .addHelpText(
    "after",
    `
With a description, the key is the one a draft from that description would
get: lowercased, characters other than letters and digits made -, the first
six words. The file ends with a blank line and the bundle line
<!-- zymase-bundle <id> -->; idea mints the bundle's ID, writes its record
.factory/bundles/<id>.json, and prints the file, the ID and the next step.
An existing file exits 1 unless --force is given. .factory/ideas/ is ignored
by git, as .factory/packets/ is.

With none, a local idea's stage is idea while there is no
.factory/packets/<key>.md, draft while that draft's marker names no issue,
and posted #<n> once it does; an idea with no bundle ID, or whose record is
missing, is listed. The open issues come from one
gh issue list --state open --limit 200 call, each with its number, title and
next step (zymase draft <n>); closed issues are not listed. When gh fails,
idea warns on stderr, lists the local ideas alone and still exits 0.

An idea can carry images (PNG, JPEG, GIF or WebP, at most 10 MB each and 10
per idea) in .factory/ideas/<key>.images/; put the files there yourself.
They are references for the draft and revise sessions only: post does not
upload them to GitHub.`,
  )
  .action((description, opts) =>
    runPacketCommand({ command: "idea", target: description ?? "", comment: "", opts }),
  );
program
  .command("draft")
  .summary("draft a packet from an issue number, an idea file or a description")
  .description(
    "Draft a packet from an issue number (123 or #123), from an idea file " +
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
  .addHelpText(
    "after",
    `
The session runs on the current checkout and reads the same
.factory/config.json as zymase build. It may read the code, the specs and the
history and run tests, but may not edit, commit or call gh, and never reads a
.env file or a denyRead path. Each question is one line, a yes/no question or
lettered (or numbered) choices, (a) …, (b) …, naming the answer the draft
assumes; an answer can be just yes or the letter plus any comment
(b, but keep the old flag for one release). Answers are folded in and the
session resumes with the draft file as it stands, so your edits to it are
kept; rounds repeat until no question is left, you skip them all, or five
rounds have run. Then the lint is printed. --budget is per round.

A split's parts each have their own Scope, Reproduction and Validation and
carry part=<n> of=<total> in their marker; a part that waits for another names
it under Blocked by as #part-<n>, blockers first. For an existing issue, part 1
replaces the issue's text. At a terminal draft prints each part's file and
title and the reason for the split before asking. With --no-ask, merge a split
later with zymase revise <issue or key> "make this one packet".

Images: for an issue, its body's and comments' images are downloaded into
.factory/packets/<issue>.images/ (GitHub-hosted https only, at most 10, 10 MB
each; a failed download only warns). For an idea file, the images in
.factory/ideas/<key>.images/ are copied there (the first 10; one over 10 MB is
skipped with a warning), as references that are not uploaded to GitHub. A
draft from a description has no images. The idea file is kept after drafting
and posting.`,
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
      "again with zymase draft --force (zymase draft <issue> --force for an issue's draft).",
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
  .addHelpText(
    "after",
    `
A draft file must be directly in .factory/packets/ and not a .body.md; a
missing draft exits 1 naming it, and so does a later part of a split
(<key>-<n>.md): revise its first part, <key>, which carries the session log.
A target that is not an issue number, a file ending in .md or a key (lowercase
letters and digits in hyphen-separated words) exits 2. When the draft's images
directory, .factory/packets/<key>.images/, holds images, the session may read
them and is asked to open any it has not seen; revise does not download an
issue's images again. A revise can split a draft too; its new parts join the
same bundle. --budget, --model, --effort and --no-ask work as for draft.`,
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
Warnings name a Why with no file, a Scope with no path in backticks (which the
station escalates without a session), a Reproduction or Validation with no
command in backticks, Non-goals of "none", and No-op rules with no condition.
check also warns about a Scope that names .github/, .claude/, .factory/ or a
top-level directory the config's escalate names whole, since a change there
always escalates; when the repository has no .github/ISSUE_TEMPLATE/factory.yml
(zymase init writes it); and when the template's sections differ from the
packet's, each section missing, extra, out of order or wrongly required named
(zymase init --force rewrites it). No warning changes the exit code.`,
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
post replaces the issue's title and body (GitHub keeps the earlier text in the
edit history) or opens a new issue, and labels it factory. Every issue it
opens or updates ends with a "Drafted with zymase" footer, added once and only
to the posted body. The draft's marker is not posted: issues carry no bundle
ID. The question about a split is answered no by Enter, and becomes
post <k> issues? with --parts. A part whose issue number post cannot read is
named in a warning and post exits 1. A draft that is not split is posted
without a question. Local images are not uploaded.`,
  )
  .action((target, opts) => runPacketCommand({ command: "post", target, comment: "", opts }));
program
  .command("build")
  .summary("work one GitHub issue's task packet to a terminal state")
  .description(
    "The factory station: one GitHub issue in, one terminal state out. Reads the issue's task " +
      "packet, runs one headless Claude Code session in a worktree " +
      "(.claude/worktrees/factory-<issue>-<id8>, on a new factory/<issue>-<id8>-<slug> branch " +
      "from origin/main, <id8> being the start of the issue's bundle ID), runs lint, typecheck, test and the packet's " +
      "Reproduction and Validation commands itself in a sandbox, checks the changed files " +
      "against the packet's Scope, and decides " +
      "PR_READY, NO_OP, ESCALATE or " +
      "RETRYABLE_FAILURE. The run's record goes to .factory/runs/.",
  )
  .addArgument(
    new Argument("<issue>", "the issue number").argParser((value) => {
      if (!/^\d+$/.test(value) || !Number(value))
        throw new InvalidArgumentError("Not an issue number.");
      return Number(value);
    }),
  )
  .option("--post", "push and open the draft PR, or comment on the issue, after the run")
  .option(
    "--force",
    "remove this issue's earlier worktree and branch, and with --post close its earlier PR, before running",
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
Task packets are drafted, revised, checked and posted with zymase draft,
revise, check and post (zymase draft <issue>; see zymase --help).

Every run starts with zymase doctor's checks; when any fails, each is written
to stderr as zymase build: <name>: <detail> with what to do, and build exits 1
before any gh call, worktree or file write. An earlier run's worktree or a
local factory/<issue>-… branch stops the run with exit 1 naming them; --force
removes them (discarding uncommitted work in the worktree) and leaves earlier
records in .factory/runs/ in place.

With --post, a PR_READY run, or an ESCALATE with commits, is pushed and opened
as a draft PR with the evidence as its description; any other run comments on
the issue, and the issue gets a factory:<state> label either way. With --force
--post, the earlier run's open PRs are closed ("Superseded by a new factory
run.") before the push (--force-with-lease), the new PR's URL is commented on
each, and the earlier run's remote branches with another name are deleted.
Without --post nothing leaves the machine: a run with a PR to open prints one
shell command line, every value quoted, that does what --post would (with
--force: gh pr close, git push --force-with-lease, gh pr create and
git push origin --delete, joined by &&).

--budget caps the spend across the session and its repair rounds: each turn
gets what is left, and no repair round starts once it is spent. --effort is
one of low, medium, high, xhigh or max (anything else exits 2); without it
claude's own default applies. The issue number is the only argument: an
unknown option, an extra word, a missing issue, or a --budget or --repairs
that is not a number exits 2 before anything runs. The worktree stays for
inspection; git worktree remove .claude/worktrees/factory-<issue>-<id8> when
done, or rerun with --force after revising the packet. Uses your Claude Code
and gh logins.

Examples:
  zymase build 123                  run, and report locally only
  zymase build 123 --post           run, then push and open the draft PR or comment
  zymase build 123 --force --post   rerun over the earlier run's worktree, branch and PR
  zymase build 123 --budget 10      raise the run's spending cap to $10`,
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
Prints archived bundle <id>, then closed #<n> (not planned) for each issue; an
issue already closed counts as done. A failed close is printed on stderr. A
target that is neither a bundle ID nor an issue number exits 2. Ideas, drafts
and runs made before bundle IDs have no record, so they cannot be archived
until zymase backfill gives them one.`,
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
    "\nPrints unarchived bundle <id>. A target that is neither a bundle ID nor an issue number exits 2.",
  )
  .action(async (target) => {
    process.exitCode = await archiveCommand(target, false);
  });
program
  .command("backfill")
  .summary("give the ideas, drafts and runs made before bundle IDs a bundle")
  .description(
    "Give every local artifact made before bundle IDs a bundle, once. A local idea with no " +
      "bundle line gets the bundle its draft or session log names, else a new one: its line " +
      "and a record (.factory/bundles/<id>.json). A " +
      "draft with no bundle ID in its marker takes its split's, its idea's " +
      "(.factory/ideas/<key>.md) or its issue's bundle, else a new one whose idea is its " +
      "issue; the ID is written into its marker, and the record lists the draft, its issue " +
      "and its session log, which is stamped. A build run with no bundle is listed in its " +
      "issue's bundle, minted when there is none; its result.json is left as it is. Nothing " +
      "goes to GitHub, and running it again finds nothing to do. Branches, worktrees, PRs " +
      "and images are not looked for, and a new record's created is the time of the " +
      "backfill. Prints a line for each artifact.",
  )
  .option("--dry-run", "print the same lines, and write nothing")
  .action((opts) => {
    process.exitCode = backfillCommand({ dryRun: Boolean(opts.dryRun) });
  });
program
  .command("init")
  .summary("write the factory issue template and a starter station config")
  .description(
    "Set up the checkout this runs in for the station: write the factory issue template " +
      "(.github/ISSUE_TEMPLATE/factory.yml), made from the packet's sections, and a starter " +
      "station config (.factory/config.json) with every field at its default. A file that " +
      "exists is left as it is, saying so (left .factory/config.json: it exists; --force " +
      "overwrites it), unless --force is given. Prints one line per file. Needs no " +
      "package manager and calls no git or gh; exits 1 outside a git checkout.",
  )
  .option("--force", "overwrite the files that exist")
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
      "the packet's sections and required flags; that gh is signed in (gh auth status) and " +
      "names the repository (gh repo view); that claude is on PATH (looked up, not run); " +
      "and that srt can start the sandbox the checks run in. Prints one line per " +
      "check, ✓ <name> or ✗ <name>: <detail> followed by what to do, and exits 1 when any " +
      "check fails (or outside a git checkout), 0 otherwise. A missing .factory/config.json " +
      "passes, as the defaults. Node's version (24 or later) is not checked. To sandbox the " +
      "checks the machine needs sandbox-exec on macOS (built in), or bubblewrap, socat and " +
      "ripgrep on Linux.",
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
      "takes answers to draft's and revise's questions, with the same arguments, options, " +
      "output and exit codes as at the terminal. It lists and edits the drafts in " +
      ".factory/packets/ and lists the runs in .factory/runs/. It listens on 127.0.0.1 only and " +
      "prints the URL to open. The jobs run claude and gh with your logins. The API has no " +
      "auth: listening on 127.0.0.1 keeps other machines out, and a request whose Host is not " +
      "127.0.0.1:<port> or localhost:<port> gets 403, against DNS rebinding. Stopping the " +
      "server (Ctrl-C) ends its jobs; the job list is " +
      "kept in memory and goes when the server stops, while drafts and runs stay on disk. It keeps a copy of the open issues and " +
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
      "install if the lockfile changed, rebuild the web app, and restart once no job is " +
      "running or waiting, on the same port",
  )
  .addHelpText(
    "after",
    `
--watch is for running zymase from a checkout of zymase while it works on
itself (lib/ui-watch.mjs): after any move of the checkout's HEAD it runs
pnpm install --frozen-lockfile if package.json or pnpm-lock.yaml changed,
builds the web app aside (ui/dist.<commit>/), and restarts into the new code.
The top bar names the commit it waits to start; open pages reload by
themselves unless a draft has unsaved edits, when they offer a Reload button.
A restart empties the job list, and a failed install or build keeps the
running server.

In a checkout, build the app with pnpm run build:ui; until then zymase ui
serves a page that lists the API and says to.

Examples:
  zymase ui              # http://127.0.0.1:4747/
  zymase ui --port 5000  # another port
  zymase ui --watch      # restart on each pull of the zymase checkout`,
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
