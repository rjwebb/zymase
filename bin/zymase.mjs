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
    "\nRun zymase <subcommand> --help for a subcommand's arguments and options.",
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
  .option("--force", "write over an existing idea file")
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
      "goes to GitHub, and running it again finds nothing to do.",
  )
  .option("--dry-run", "say what it would stamp and list, and write nothing")
  .action((opts) => {
    process.exitCode = backfillCommand({ dryRun: Boolean(opts.dryRun) });
  });
program
  .command("init")
  .summary("write the factory issue template and a starter station config")
  .description(
    "Set up the checkout this runs in for the station: write the factory issue template " +
      "(.github/ISSUE_TEMPLATE/factory.yml), made from the packet's sections, and a starter " +
      "station config (.factory/config.json) with every field at its default, and add the " +
      "station's local directories (.factory/packets/, ideas/, runs/, bundles/) to .gitignore. " +
      "A file that exists is left as it is unless --force is given. Prints one line per file. Needs no " +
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
      "the packet's sections; that gh is signed in and names the repository; that claude is " +
      "on PATH; and that srt can start the sandbox the checks run in. Prints one line per " +
      "check, ✓ <name> or ✗ <name>: <detail> followed by what to do, and exits 1 when any " +
      "check fails (or outside a git checkout), 0 otherwise.",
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
