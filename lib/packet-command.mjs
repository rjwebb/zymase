// @ts-check
/**
 * `zymase idea`, `brainstorm`, `draft`, `revise`, `check` and `post`: help
 * write the task packets `zymase build` works from
 * (.github/ISSUE_TEMPLATE/factory.yml).
 *
 * Work goes through three stages: an idea (a GitHub issue, or a local idea
 * file in .factory/ideas/), a draft (.factory/packets/<key>.md, made by
 * `draft`) and a posted issue labelled factory (made or updated by `post`).
 * Between writing an idea and drafting it, `brainstorm` may work out the
 * problem behind a local idea; the idea stays at the stage idea.
 *
 *   zymase idea "add a dark mode"          write an idea to .factory/ideas/<key>.md
 *   zymase brainstorm .factory/ideas/<key>.md
 *                                          ask about the idea's problem and write a
 *                                          more detailed idea over the file's text
 *   zymase idea                            list the local ideas with their stage, then
 *                                          the open GitHub issues with no draft
 *   zymase draft 123                       draft a packet from issue #123
 *   zymase draft .factory/ideas/<key>.md   draft one from an idea file, as <key>.md
 *   zymase draft "dead magic links show INVALID_TOKEN"
 *                                          draft one for a new issue from a description
 *   zymase revise 123 "comment"            revise issue #123's draft with a comment
 *   zymase revise <key> "comment"          revise .factory/packets/<key>.md, a draft for
 *                                          a new issue (or name the file itself)
 *   zymase check 123                       lint an issue's packet
 *   zymase check <file>                    lint a draft file
 *   zymase post <file>                     lint the draft, then write it to its issue,
 *                                          or open a new issue labelled factory
 *
 * `draft` runs one headless Claude Code session on this checkout that may
 * read the code, specs and history and run tests, but not edit, commit or
 * call gh (the tool lists are packetSessionTools() in lib/packet.mjs). Its
 * sessions start with the same reduced environment as `zymase build`'s
 * (sessionEnv() in lib/session.mjs) and, as builds do, run with the
 * operator's hooks and project MCP servers turned off (--settings
 * packetSessionSettings(); brainstorm and revise sessions too). Before the session, `draft` and `revise`
 * run `git fetch origin main` (checkoutBehind()) and, when HEAD is behind
 * origin/main, warn on stderr with the number of commits and point to
 * `git pull`; when the fetch fails they warn and go on. They never pull or
 * change the checkout, and the session still runs on it. It fills every section, grounding Why in the code and the specs,
 * runs the Reproduction it proposes to see whether it fails, and lists the
 * decisions it guessed at as questions. The draft goes to
 * .factory/packets/<issue or slug>.md, for you to edit; nothing is posted
 * until `post`, unless `draft` or `revise` is given --post. At a terminal, `draft` then asks each question in turn
 * (Enter keeps the guess) and resumes the same session with the answers
 * and the draft file as it stands, which revises the draft and may ask
 * questions the answers open; this repeats until no new question is left,
 * every question is skipped, or after five rounds. Options for `draft`:
 * --model <name>, --effort <level>, --budget <usd> (default 10, per round), --force to
 * overwrite an existing draft, --no-ask to print the questions instead,
 * --post to post the draft when it is done. With --post, once the last
 * question round ends and the bundle's draft cost is recorded, the draft is
 * posted as `post <draft> --yes` posts it, through packetCommand() so the
 * action log gets its own `post` entry: a required section left empty posts
 * nothing and keeps the draft, and the marker decides whether it updates an
 * issue or opens one. Post's output replaces the "edit the draft, then:
 * zymase post" line, and the command exits with post's exit code (the
 * highest, when it posts several drafts). `zymase ui` sends --post for every
 * draft and revise the board starts.
 *
 * Every packet merges on its own and leaves main green, and the session
 * answers with more than one only when the idea is really several ideas.
 * Each packet becomes a draft and bundle of its own: the first is written to
 * <issue or slug>.md, keeping that draft's bundle and issue; each other one
 * is a sibling, <issue or slug>-<n>.md with the lowest n >= 2 whose .md,
 * .jsonl and .images are all free, with a new bundle record (`idea` null,
 * `from` the idea it was drafted from, lib/bundle.mjs), a copy of the
 * draft's session log stamped with that bundle and a copy of its images
 * directory. A packet that waits for another names it under Blocked by as
 * `#part-<n>` in the session's answer; before writing, zymase rewrites it to
 * `#<issue>` when packet n's draft names an issue, else to the placeholder
 * `#draft-<key>` (its file name without .md), which `post` fills in. Several
 * packets are printed as each `draft: <file>` and title, then `the session
 * drafted <n> packets, each its own bundle`. Question rounds send the drafts
 * this command wrote and write each back, a sibling keeping its file, bundle
 * and issue; a later round with fewer packets deletes the siblings this
 * command made beyond the answer (file, log copy, images copy and record),
 * except one whose marker names an issue (it was posted): that one is kept,
 * its issue left as it is, and a warning names both. Drafts from earlier
 * commands are never touched. The draft cost goes on the first packet's
 * bundle.

 * For an issue, `draft` first downloads the images in its body and comments
 * (issueImages() in lib/factory.mjs: GitHub-hosted only, at most 10,
 * 10 MB each) into .factory/packets/<issue>.images/, lists them at the end of
 * the prompt, and passes that directory with --add-dir, so the session opens
 * them with Read; a failed download only warns. The prompt carries the issue
 * body's text, not the comments'. For an idea file, `draft` empties
 * .factory/packets/<key>.images/ and copies the images in
 * .factory/ideas/<key>.images/ into it (PNG, JPEG, GIF or WebP files, at most
 * 10, 10 MB each), lists them at the end of the prompt ("The idea holds n
 * images"), passes the directory the same way, and says so on stderr; with
 * none it removes the directory. `revise` passes the draft's images directory
 * when it holds images, and lists every file there in its prompt, so images
 * added after drafting reach the session; it does not download an issue's
 * images again. A draft from a plain description has no images. Local images
 * (an idea's, or ones added to a draft) are references for draft and revise
 * only: `post` does not upload them to GitHub, so the build session does not
 * see them. The helpers that list, add and remove them are in lib/packet.mjs.
 *
 * `idea` starts no session. With a description it writes the text to
 * .factory/ideas/<key>.md (the key as a draft from that description would
 * have, `draftKey` in lib/packet.mjs), ending with the line
 * `<!-- zymase-bundle <id> -->` of the bundle it starts (its record is
 * .factory/bundles/<id>.json, lib/bundle.mjs), and prints that ID. It exits 1
 * if that file exists, unless --force is given, which keeps the idea's bundle
 * ID; it makes no gh call. With none it lists each
 * local idea with its first line and its stage (`ideaStage`: idea, draft,
 * or posted #<n>), leaving out each whose bundle record is archived (zymase
 * archive, lib/archive.mjs), then the repository's open issues (one `gh issue list`,
 * at most 200) that have no .factory/packets/<n>.md and no factory label,
 * since `post` labels every issue it writes, from any checkout. When gh
 * fails it warns and lists the local ideas only, and still exits 0. Ideas,
 * like drafts, are local and not meant to be committed: `zymase init`
 * (lib/init.mjs) makes the root .gitignore ignore .factory/ apart from
 * config.json.
 * `draft` given an existing .md file under .factory/ideas/ drafts from its
 * text without the bundle line, keyed by its name, so the draft is .factory/packets/<key>.md; the
 * idea file is kept, and its stage is read from that draft.
 *
 * `brainstorm` takes an idea file directly in .factory/ideas/ (exit 1 when it
 * is missing or elsewhere) or a description, which it first writes as `idea`
 * does (exit 1 when that file exists); it takes no issue number and calls no
 * gh. It runs one headless session with draft's read-only tools
 * (packetSessionTools()), passing .factory/ideas/<key>.images/ with --add-dir
 * and listing its files in the prompt when it holds images, and logs it to
 * .factory/ideas/<key>.jsonl (stamped with the idea's bundle and listed in its
 * record, as draft's log is). The seed prompt gives the idea's text without
 * the bundle line and asks the session to understand the problem rather than
 * design the change: what it is, when it happens, how often, how painful, who
 * is affected, how it is handled today and what solution the owner proposes,
 * reading the code for context. The session answers BRAINSTORM_SCHEMA
 * (lib/packet.mjs): the improved idea under fixed headings, and up to five
 * open questions. At a terminal the questions are asked through `io.ask()`
 * with brainstorm's intro line, and the session is resumed with the answers,
 * round after round with no limit, until the owner ends it (Ctrl-D, or a
 * round with every answer empty) or the session asks nothing more. Ctrl-D
 * after some answers in a round resumes the session once more for the final
 * idea; otherwise the last idea is used as it stands. With --no-ask or no
 * terminal there is one round and its questions are printed. The idea then
 * replaces the idea file's text, keeping its bundle line, so its stage stays
 * idea; the original text survives only in the session log. A session that
 * ends without an idea exits 1 naming the log and leaves the file as it was.
 * It prints the file, the next step (`zymase draft <file>`) and the total cost
 * (the session's latest total, below) and time. Options: --model, --effort,
 * --budget (per round) and --no-ask.
 *
 * `revise` names its draft by an issue number (.factory/packets/<n>.md), by
 * the draft file itself, which must be directly in .factory/packets/ and not
 * a .body.md, or by the draft's key (.factory/packets/<key>.md), so a draft
 * for a new issue can be revised too. A missing draft file exits 1 naming
 * it. `revise` works on that one draft, sibling or not: it resumes the
 * session in the draft's own session log .factory/packets/<key>.jsonl with
 * --fork-session (so siblings, whose logs start as copies of one log, never
 * mix conversations), with your comment and the draft file as it stands, so
 * hand edits to the file are kept. The revised draft is written back, and
 * any questions the comment opens go through the same rounds as `draft`'s.
 * The session answers with more than one packet only when the comment asks
 * for a split; the others become new siblings, as `draft`'s do. A draft
 * whose session cannot be resumed is drafted again with `draft --force`.
 * `revise` takes --model, --effort, --budget, --no-ask and --post; with
 * --post, each draft it wrote is posted.
 *
 * `draft`, `revise` and `brainstorm` print the session cost (estimated at API
 * prices). A `result` event's `total_cost_usd` is its session's running total,
 * which carries on across `--resume`, so the cost is each session's latest
 * total, summed over the command's sessions (sessionCosts(),
 * lib/session.mjs), not the sum of its turns. `revise` counts only what it
 * adds to the session it resumes: its latest total less that session's total
 * in the log before it ran (sessionTotal(), lib/packet.mjs). The bundle's
 * draft cost is what `draft` printed, plus what each later `revise` printed;
 * its time is the sum of the turns' `duration_ms`.
 *
 * `check` and `post` report the packet's empty required sections (which make
 * the station escalate) and warnings about sections too vague to act on
 * alone; `post` refuses a packet with an empty required section. `check` also
 * warns when the repository's .github/ISSUE_TEMPLATE/factory.yml is missing
 * (`zymase init` writes it) or its sections differ from the packet's
 * (`zymase init --force` rewrites it); neither warning changes its exit code.
 * `check` also fails (✗, exit 1) for each `#draft-<key>` naming no draft in
 * .factory/packets/ and each `#part-<n>` left in the body
 * (`draftRefProblems`); for an issue it checks the issue body's
 * placeholders against .factory/packets/ the same way.
 *
 * `post` posts the one draft named, without a question (--yes is accepted
 * and does nothing), and refuses one with an empty required section or a
 * placeholder `check` would fail. When it opens an issue, it writes the
 * issue's number into the draft's marker, so posting the draft again updates
 * that issue. Each `#draft-<key>` whose draft in .factory/packets/ names an
 * issue is sent as `#<issue>`; one under Blocked by that is still a draft
 * prints `! <file> is blocked by <key>, which is not posted yet; #draft-<key>
 * stays in its issue until it is`, which is not an error. Once a draft opens
 * an issue, every posted draft whose body names it as `#draft-<key>` is
 * written again with the number filled in, and its issue edited (`filled in
 * #draft-<key> in <url>`). When gh opens an issue whose number cannot be
 * read from its output, the draft is left with no issue and post exits 1,
 * since posting it again would open another issue. Every issue body `post`
 * writes ends with the "Drafted with zymase" footer (`withFooter` in
 * lib/packet.mjs), so readers can tell a Claude Code session drafted it; the
 * draft file has no footer.
 *
 * Every draft's artifacts carry its bundle's ID (lib/bundle.mjs) and are
 * listed in its record: `draftBundle()` in lib/packet.mjs chooses the ID
 * before any session runs; each draft's marker gets `bundle=` and its file
 * is in `packets` (a sibling a later round deletes takes its record with
 * it); the session log starts with
 * `sessionLogStamp()`'s line and is in `logs`; the images directory holds a
 * `.zymase-bundle` file with the ID and is in `images`. `post` first gives a
 * draft with no ID one, from the same sources, written into its marker, then
 * adds the draft's file to `packets` and the issue it opens or updates to
 * `issues`. No bundle ID goes to GitHub: the marker is not part of the posted
 * body, and posted issues carry none in their title, labels or comments.
 *
 * Each subcommand that does something records it in the action log,
 * .factory/log/actions.db (lib/log.mjs), with its bundle ID and issue number
 * when known, and `via` `ui` with the job's ID under `zymase ui`, `cli`
 * otherwise: `idea` when an idea is written (with its file);
 * `draft-started` / `revise-started` when the session is about to run, and
 * `draft-finished` / `revise-finished` when the command ends; `check`; and
 * `post` (with the issues it posted or updated). Each `-finished`, `check`
 * and `post` entry carries the exit code. Listing ideas and `brainstorm`
 * record nothing. A failed write to the log only warns.
 *
 * `zymase --help` lists the subcommands and `zymase <subcommand> --help`
 * describes one; help wins wherever -h or --help appears. An unknown option,
 * a missing or extra argument, or a revise target that is not an issue
 * number, a draft file (ending in .md) or a draft key exits 2
 * with a message on stderr (bin/zymase.mjs parses them), before any gh call
 * or session.
 *
 * Everything the subcommands print and ask goes through an I/O object
 * (lib/io.mjs). From the command line it is the terminal's, and "at a
 * terminal" above means stdin and stdout are both TTYs; under `zymase ui` it
 * is a job's (lib/ui-jobs.mjs), and the questions are asked in the web app.
 */
import { execFile } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import {
  addToBundle,
  bundleFile,
  bundleLine,
  bundleOf,
  createBundle,
  readBundle,
  removeFromBundle,
  setBundleDraft,
  withoutBundleLine,
} from "./bundle.mjs";
import {
  checkoutRoot,
  escalatingSummary,
  imagesNote,
  issueImages,
  loadConfig,
  localImagesNote,
  pathIn,
  REQUIRED_SECTIONS,
  readPacket,
  SECTION_ORDER,
  templateSections,
} from "./factory.mjs";
import { TEMPLATE_PATH } from "./init.mjs";
import { exitCodeOf, terminalIo } from "./io.mjs";
import { downloadIssueImages } from "./issue-images.mjs";
import { actionVia, recordAction } from "./log.mjs";
import { detectPackageManager } from "./package-manager.mjs";
import {
  BRAINSTORM_HEADINGS,
  BRAINSTORM_SCHEMA,
  copyLocalImages,
  DRAFT_SCHEMA,
  draftBundle,
  draftKey,
  draftRefProblems,
  draftRefs,
  imagesDirFor,
  isLogStamp,
  lastSessionId,
  lint,
  listIdeas,
  listLocalImages,
  packetSessionSettings,
  packetSessionTools,
  readDraft,
  renderDraft,
  resolveDrafts,
  sessionLogStamp,
  sessionTotal,
  withBundle,
  withFooter,
  withIssue,
  writeIdea,
} from "./packet.mjs";
import { runSession, sessionCosts } from "./session.mjs";

const execFileAsync = promisify(execFile);

/**
 * @typedef {(...args: string[]) => Promise<string>} Gh  runs gh with the arguments and resolves
 *   with its stdout, or rejects with an error carrying gh's `stderr` and a `message` (ghFailure())
 */

/**
 * A Gh that runs gh in `repoRoot` with the operator's login. gh runs as a
 * child process without blocking the event loop, so under `zymase ui` other
 * requests and the job event streams are served while it runs.
 * @param {string} repoRoot
 * @returns {Gh}
 */
export function ghIn(repoRoot) {
  return async (...a) =>
    (
      await execFileAsync("gh", a, {
        cwd: repoRoot,
        encoding: "utf8",
        // `gh issue list --limit 200` can run well past execFile's 1 MiB default
        maxBuffer: 64 * 1024 * 1024,
      })
    ).stdout;
}

/**
 * Runs `git fetch origin main` in `repoRoot` (never prompting for credentials,
 * giving up after 60 s), then counts the commits of origin/main that HEAD lacks.
 * It changes nothing in the checkout but the remote-tracking branch. git runs
 * without blocking the event loop.
 * @param {string} repoRoot
 * @returns {Promise<{ behind: number } | { error: string }>} the count, or why it could not be had
 */
export async function checkoutBehind(repoRoot) {
  /** @type {import("node:child_process").ExecFileOptionsWithStringEncoding} */
  const options = {
    cwd: repoRoot,
    encoding: "utf8",
    timeout: 60_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  };
  try {
    await execFileAsync("git", ["fetch", "origin", "main"], options);
    const { stdout: count } = await execFileAsync(
      "git",
      ["rev-list", "--count", "HEAD..origin/main"],
      options,
    );
    return { behind: Number(count.trim()) || 0 };
  } catch (e) {
    const err = /** @type {{ stderr?: string | Buffer, message?: string }} */ (e);
    const stderr = String(err.stderr ?? "").trim();
    const first = (stderr || String(err.message ?? e)).split("\n")[0].trim();
    return { error: first };
  }
}

/**
 * The repository gh works on, as `owner/name`.
 * @param {Gh} gh
 * @returns {Promise<string>}
 */
export async function ghRepoName(gh) {
  return JSON.parse(await gh("repo", "view", "--json", "nameWithOwner")).nameWithOwner;
}

/**
 * The repository's open issues (up to 200), from one `gh issue list` call,
 * for `listIdeas`.
 * @param {Gh} gh
 * @param {string} repo `owner/name`
 * @returns {Promise<import("./packet.mjs").ListedIssue[]>}
 */
export async function openIssues(gh, repo) {
  return JSON.parse(
    await gh(
      "issue",
      "list",
      "-R",
      repo,
      "--state",
      "open",
      "--json",
      "number,title,labels,url,createdAt,updatedAt",
      "--limit",
      "200",
    ),
  );
}

/**
 * A pull request as `factoryPrs` lists it, with the branch it was opened
 * against (`baseRefName`) and when it was opened, last updated and merged on GitHub (ISO 8601),
 * when known (`mergedAt` only for a merged PR).
 * @typedef {{ number: number, title: string, url: string, state: string, headRefName: string,
 *   baseRefName?: string, createdAt?: string, updatedAt?: string, mergedAt?: string }} FactoryPr
 */

/**
 * The repository's pull requests in any state (up to 200, newest first) from
 * the station's `factory/` branches, from one `gh pr list` call. GitHub's
 * search (`head:factory/`, branches beginning with `factory/`) picks them, so
 * other PRs do not use up the 200; the prefix is checked again here, as the
 * search is looser than a prefix match.
 * @param {Gh} gh
 * @param {string} repo `owner/name`
 * @returns {Promise<FactoryPr[]>}
 */
export async function factoryPrs(gh, repo) {
  /** @type {FactoryPr[]} */
  const prs = JSON.parse(
    await gh(
      "pr",
      "list",
      "-R",
      repo,
      "--state",
      "all",
      "--search",
      "head:factory/",
      "--json",
      "number,title,url,state,headRefName,baseRefName,createdAt,updatedAt,mergedAt",
      "--limit",
      "200",
    ),
  );
  return prs
    .filter((pr) => pr.headRefName?.startsWith("factory/"))
    .map(
      ({
        number,
        title,
        url,
        state,
        headRefName,
        baseRefName,
        createdAt,
        updatedAt,
        mergedAt,
      }) => ({
        number,
        title,
        url,
        state,
        headRefName,
        ...(baseRefName === undefined ? {} : { baseRefName }),
        ...(createdAt === undefined ? {} : { createdAt }),
        ...(updatedAt === undefined ? {} : { updatedAt }),
        // gh gives "" (or null) for a PR that is not merged
        ...(typeof mergedAt === "string" && mergedAt !== "" ? { mergedAt } : {}),
      }),
    );
}

/**
 * Why a gh call failed, from what it printed on stderr or its message.
 * @param {unknown} e
 */
export function ghFailure(e) {
  const why = /** @type {{ stderr?: string, message?: string }} */ (e);
  return (why?.stderr || why?.message || String(e)).trim();
}

/**
 * Runs one of `zymase idea`, `brainstorm`, `draft`, `revise`, `check` and `post`. bin/zymase.mjs
 * parses the command line before calling it, so help and bad arguments never
 * reach here. Everything it prints and asks goes through `io` (lib/io.mjs),
 * and it resolves with the exit code (0, 1 or 2) instead of exiting.
 * @param {{ command: string, target: string, comment: string, opts: { model?: string, effort?: string, budget?: string, force?: boolean, ask?: boolean, yes?: boolean, post?: boolean } }} parsed
 * @param {import("./io.mjs").Io} [io]
 * @returns {Promise<number>}
 */
export async function packetCommand(parsed, io = terminalIo()) {
  /** @type {Logged} */
  const logged = { repoRoot: null, started: false, bundle: null, issue: null, details: {} };
  let code;
  try {
    code = await packetRun(parsed, io, logged);
  } catch (e) {
    code = exitCodeOf(e);
  }
  // check and post, and a draft or revise whose session started, end with an entry in the
  // action log that carries the exit code, however they ended.
  const { command } = parsed;
  const action = ["check", "post"].includes(command)
    ? command
    : ["draft", "revise"].includes(command) && logged.started
      ? `${command}-finished`
      : null;
  if (action && logged.repoRoot)
    recordAction(logged.repoRoot, {
      action,
      ...actionVia(io),
      bundle: logged.bundle,
      issue: logged.issue,
      details: { ...logged.details, exit: code },
    });
  return code;
}

/**
 * What packetRun() found out for the action log entry packetCommand() writes
 * when the command ends: the checkout, whether a draft or revise session
 * started, and the bundle, issue and other details of the action.
 * @typedef {{ repoRoot: string | null, started: boolean, bundle: string | null, issue: number | null, details: Record<string, unknown> }} Logged
 */

/**
 * How an issue template's sections differ from `SECTION_ORDER` (labels and
 * their order) and `REQUIRED_SECTIONS` (which are required): the missing,
 * extra and misordered sections and those whose required flag differs, or an
 * empty string when they match.
 * @param {string} text the template's text
 * @returns {string}
 */
function templateDrift(text) {
  const fields = templateSections(text);
  const labels = fields.map((f) => f.label);
  const problems = [];
  const missing = SECTION_ORDER.filter((s) => !labels.includes(s));
  if (missing.length) problems.push(`missing ${missing.join(", ")}`);
  const extra = labels.filter((l) => !SECTION_ORDER.includes(l));
  if (extra.length) problems.push(`extra ${extra.join(", ")}`);
  const known = labels.filter((l) => SECTION_ORDER.includes(l));
  const expected = SECTION_ORDER.filter((s) => labels.includes(s));
  if (known.join("\n") !== expected.join("\n"))
    problems.push(`out of order: ${known.join(", ")} (expected ${expected.join(", ")})`);
  for (const f of fields)
    if (SECTION_ORDER.includes(f.label) && f.required !== REQUIRED_SECTIONS.includes(f.label))
      problems.push(
        `${f.label} is ${f.required ? "required" : "optional"} but should be ${f.required ? "optional" : "required"}`,
      );
  return problems.join("; ");
}

/** The intro line brainstorm's questions are asked under. */
export const BRAINSTORM_ASK_INTRO =
  "questions for you (Enter skips one, Ctrl-D ends and writes the idea):";

/**
 * The brainstorming session's answer, from its structured output or the last
 * JSON block in its text: an `idea` that is not empty, and its questions.
 * Null when the session gave none.
 * @param {any} r the session's result event
 * @returns {{ idea: string, questions: string[] } | null}
 */
function brainstormAnswer(r) {
  const isAnswer = (a) => typeof a?.idea === "string" && a.idea.trim() !== "";
  const shape = (a) => ({
    idea: a.idea,
    questions: Array.isArray(a.questions) ? a.questions.filter((q) => typeof q === "string") : [],
  });
  if (isAnswer(r?.structured_output)) return shape(r.structured_output);
  const text = typeof r?.result === "string" ? r.result : "";
  for (const m of [...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)\n```/g)].reverse()) {
    try {
      const parsed = JSON.parse(m[1]);
      if (isAnswer(parsed)) return shape(parsed);
    } catch {
      // not JSON
    }
  }
  return null;
}

/**
 * `zymase brainstorm <idea file or "description">`: one read-only session that
 * asks the owner about the problem behind an idea, round by round, and writes
 * the improved idea over the idea file's text (see the module comment).
 * @param {{ repoRoot: string, config: import("./factory.mjs").StationConfig, ideasDir: string,
 *   shown: (file: string) => string, target: string,
 *   opts: { model?: string, effort?: string, budget?: string, ask?: boolean },
 *   io: import("./io.mjs").Io }} run
 * @returns {Promise<number>}
 */
async function brainstormRun({ repoRoot, config, ideasDir, shown, target, opts, io }) {
  /** @type {string} */
  let ideaFile;
  if (target.endsWith(".md")) {
    ideaFile = path.resolve(target);
    if (path.dirname(ideaFile) !== ideasDir) {
      io.err(`${shown(ideaFile)} is not an idea file in ${shown(ideasDir)}`);
      return 1;
    }
    if (!existsSync(ideaFile)) {
      io.err(`${shown(ideaFile)} does not exist; write it with zymase idea "<description>"`);
      return 1;
    }
  } else {
    // A description is written down first, as zymase idea does.
    const written = writeIdea(repoRoot, target);
    if (!written.written) {
      io.err(
        `${shown(written.file)} exists; brainstorm it with zymase brainstorm ${shown(written.file)}`,
      );
      return 1;
    }
    ideaFile = written.file;
    io.out(`idea: ${shown(ideaFile)}`);
    io.out(`bundle: ${written.bundle}`);
  }

  const text = readFileSync(ideaFile, "utf8");
  const bundle = bundleOf(text);
  const description = withoutBundleLine(text).trim();
  const imagesDir = imagesDirFor(ideaFile);
  const images = listLocalImages(imagesDir);
  const tools = packetSessionTools(images.length ? imagesDir : undefined, config);
  const headings = BRAINSTORM_HEADINGS.join(", ");
  // The brainstorming session's rules: understand the problem rather than design the change,
  // read the code for context, write only what is known and ask about the gaps.
  const rules = `You help the owner of this repository work out what an idea actually is, before anyone drafts a change for it. Your job is to understand the problem, not to design the change: do not plan the implementation, write code or decide how it should be built.

Find out, for the idea:
- what the problem is;
- when it happens;
- how often it happens;
- how painful it is;
- who is affected;
- how users deal with it today;
- what solution the owner proposes, if any.

Read CLAUDE.md, the code and the history to see how things work now, so that you can describe the problem in the code's terms and do not ask what the code already answers. You may read, but not edit, commit or call gh.

Answer with "idea": the improved idea as Markdown, under these headings (## each), in this order: ${headings}. Write only what the owner said or the code shows; where something is not known, say so under Open questions instead of inventing an answer. And with "questions": up to five open questions for the owner, aimed at the biggest gaps in your understanding of the questions above. Ask open questions, not yes/no questions with a guess. Return no questions when you have nothing left to ask.`;
  const args = [
    "--print",
    "--output-format",
    "stream-json",
    "--verbose",
    "--max-turns",
    "60",
    "--max-budget-usd",
    String(opts.budget ?? "10"),
    // Hooks and project MCP servers off, as in builds (packetSessionSettings()).
    "--settings",
    packetSessionSettings(),
    "--allowedTools",
    ...tools.allowed,
    "--disallowedTools",
    ...tools.denied,
    // --add-dir takes several values, so it sits before an option that takes one.
    ...(images.length ? ["--add-dir", imagesDir] : []),
    "--json-schema",
    JSON.stringify(BRAINSTORM_SCHEMA),
    "--append-system-prompt",
    rules,
    ...(opts.model ? ["--model", opts.model] : []),
    ...(opts.effort ? ["--effort", opts.effort] : []),
  ];

  // The session log sits beside the idea, stamped with the idea's bundle and listed in its record.
  const log = ideaFile.replace(/\.md$/, ".jsonl");
  if (bundle) {
    const logText = existsSync(log) ? readFileSync(log, "utf8") : "";
    if (!logText.split("\n").some((line) => isLogStamp(line)))
      writeFileSync(log, `${sessionLogStamp(bundle)}\n${logText}`);
    addToBundle(repoRoot, bundle, "logs", path.relative(repoRoot, log));
  }

  const interactive = io.interactive && opts.ask;
  const sessionIo = { onEvent: io.onEvent, err: io.err, signal: io.signal };
  const note = localImagesNote(images);
  const seed = `Help the owner work out this idea. Understand the problem, not the change: read the code for context, then answer with the idea as you understand it so far and your questions about the gaps.

The idea as the owner wrote it:

${description}${note ? `\n\n${note}` : ""}`;
  io.err(`brainstorming the idea ${shown(ideaFile)} on this checkout; session log ${shown(log)}`);
  let result = await runSession({ ...sessionIo, args, prompt: seed, cwd: repoRoot, log });
  // Each round resumes the same session, whose total_cost_usd carries on: keep the latest.
  const costs = sessionCosts();
  costs.add(result);
  let ms = result?.duration_ms ?? 0;
  const noIdea = () => {
    io.err(
      `the session ended without an idea${result?.subtype ? ` (${result.subtype})` : ""}; see ${shown(log)}; ${shown(ideaFile)} is unchanged`,
    );
    return 1;
  };
  let answer = brainstormAnswer(result);
  if (!answer) return noIdea();
  let idea = answer.idea;

  // No round limit: the rounds go on until the owner ends them, or the session has nothing
  // left to ask; without a terminal (or with --no-ask) there is one round.
  for (;;) {
    const questions = answer.questions;
    if (!questions.length) break;
    if (!interactive || !result?.session_id) {
      io.out("\nopen questions about the idea:");
      for (const q of questions) io.out(`  - ${q}`);
      break;
    }
    const answers = await io.ask(questions, { intro: BRAINSTORM_ASK_INTRO });
    const given = answers.filter(({ a }) => a);
    // Ctrl-D before any answer, or every answer empty: the owner ends it with the last idea.
    if (!given.length) break;
    const ended = Boolean(answers.ended);
    const pairs = answers.map(({ q, a }) => `Q: ${q}\nA: ${a || "(skipped)"}`).join("\n\n");
    const prompt = ended
      ? `The owner answered some of your questions and then ended the conversation. Fold these answers into the idea and answer with the final "idea", under the same headings, and no questions:

${pairs}`
      : `The owner answered your questions. Fold the answers into the idea, under the same headings, and ask about the gaps that remain, without repeating a question above, answered or skipped:

${pairs}`;
    io.err(ended ? "\nwriting the final idea" : "\nrevising the idea with your answers");
    result = await runSession({
      ...sessionIo,
      args,
      prompt,
      cwd: repoRoot,
      log,
      resumeId: result.session_id,
    });
    costs.add(result);
    ms += result?.duration_ms ?? 0;
    answer = brainstormAnswer(result);
    if (!answer) return noIdea();
    idea = answer.idea;
    if (ended) break;
  }
  io.close?.();

  // The improved idea replaces the file's text; the bundle line is kept, so its stage (read
  // from its draft) and its bundle are unchanged. The original text is only in the log.
  writeFileSync(ideaFile, `${idea.trim()}\n${bundle ? `\n${bundleLine(bundle)}\n` : ""}`);
  io.out(`\nidea: ${shown(ideaFile)}`);
  io.out(`draft it with: zymase draft ${shown(ideaFile)}`);
  io.out(`session cost (estimated at API prices): $${costs.total().toFixed(2)}`);
  io.out(`session time: ${Math.round(ms / 1000)}s`);
  return 0;
}

/**
 * @param {{ command: string, target: string, comment: string, opts: { model?: string, effort?: string, budget?: string, force?: boolean, ask?: boolean, yes?: boolean, post?: boolean } }} parsed
 * @param {import("./io.mjs").Io} io
 * @param {Logged} logged filled in for the action log
 * @returns {Promise<number>}
 */
async function packetRun(parsed, io, logged) {
  const { command, target, comment, opts } = parsed;

  // The repository worked on is the checkout the command runs in, and its station config
  // (.factory/config.json). Found without git, since `check` and `post` lint a draft with no
  // process call before any gh call.
  const repoRoot = checkoutRoot(process.cwd());
  if (!repoRoot) {
    io.err(`zymase ${command}: ${process.cwd()} is not in a git checkout`);
    return 2;
  }
  const config = loadConfig(repoRoot);
  // Every subcommand stops here, before any session, file write or gh call, in a repository
  // whose package manager the station cannot tell or has no entry for.
  const detected = detectPackageManager(repoRoot);
  if (!detected.manager) {
    io.err(`zymase ${command}: cannot tell the repository's package manager: ${detected.error}`);
    return 1;
  }
  logged.repoRoot = repoRoot;
  const packetsDir = path.join(repoRoot, ".factory", "packets");
  /** The repository as `owner/name`, from gh, read once when a command first needs it. */
  let repoName = "";
  const repo = async () => {
    repoName ||= await ghRepoName(gh);
    return repoName;
  };

  const gh = ghIn(repoRoot);
  const isIssue = /^#?\d+$/.test(target);
  const issueNumber = isIssue ? Number(target.replace("#", "")) : null;
  const fetchIssue = async (n) =>
    JSON.parse(
      await gh(
        "issue",
        "view",
        String(n),
        "-R",
        await repo(),
        "--json",
        "number,title,body,url,comments",
      ),
    );

  const ideasDir = path.join(repoRoot, ".factory", "ideas");
  /** A path as the user would type it from where the command runs. */
  const shown = (file) => path.relative(process.cwd(), file);

  if (command === "idea") {
    if (target) {
      const written = writeIdea(repoRoot, target, opts.force);
      const { file } = written;
      if (!written.written) {
        io.err(`${shown(file)} exists; edit it, or pass --force to write over it`);
        return 1;
      }
      recordAction(repoRoot, {
        action: "idea",
        ...actionVia(io),
        bundle: written.bundle,
        details: { file: path.relative(repoRoot, file) },
      });
      io.out(`idea: ${shown(file)}`);
      io.out(`bundle: ${written.bundle}`);
      io.out(`draft it with: zymase draft ${shown(file)}`);
      return 0;
    }
    /** @type {import("./packet.mjs").ListedIssue[]} */
    let issues = [];
    let ghFailed = false;
    try {
      issues = await openIssues(gh, await repo());
    } catch (e) {
      ghFailed = true;
      io.err(`! could not list the GitHub issues (${ghFailure(e)}); listing the local ideas only`);
    }
    const listed = listIdeas(repoRoot, issues);
    // An idea whose bundle is archived (zymase archive) is left out here only; listIdeas
    // still gives it, for the web app's archived stage.
    listed.local = listed.local.filter(
      (idea) => !(idea.bundle && readBundle(repoRoot, idea.bundle)?.archived),
    );
    io.out(
      listed.local.length ? "local ideas:" : 'no local ideas (add one with zymase idea "...")',
    );
    for (const idea of listed.local) {
      const { stage } = idea;
      const where = stage.stage === "posted" ? `posted #${stage.issue}` : stage.stage;
      const next = stage.stage === "idea" ? `  (zymase draft ${shown(idea.file)})` : "";
      io.out(`  ${shown(idea.file)}  [${where}]  ${idea.title}${next}`);
    }
    if (!ghFailed) {
      io.out(
        listed.issues.length
          ? "\nGitHub issues with no draft:"
          : "\nno open GitHub issue without a draft",
      );
      for (const issue of listed.issues)
        io.out(`  #${issue.number}  ${issue.title}  (zymase draft ${issue.number})`);
    }
    return 0;
  }

  if (command === "brainstorm")
    return brainstormRun({ repoRoot, config, ideasDir, shown, target, opts, io });

  /** Prints a lint result; returns false when a required section is empty. */
  function report({ missing, warnings }) {
    for (const m of missing) io.out(`✗ "${m}" is empty: a factory run would escalate`);
    for (const w of warnings) io.out(`! ${w}`);
    if (!missing.length && !warnings.length) io.out("✓ the packet is complete");
    return missing.length === 0;
  }

  /** Whether `.factory/packets/<key>.md` exists: the draft a `#draft-<key>` names. */
  const draftExists = (/** @type {string} */ key) => existsSync(path.join(packetsDir, `${key}.md`));

  if (command === "check") {
    logged.issue = issueNumber;
    if (!isIssue) logged.details.file = path.relative(repoRoot, path.resolve(target));
    const draft = isIssue ? null : readDraft(readFileSync(target, "utf8"));
    logged.bundle = draft?.bundle ?? null;
    const body = draft ? draft.body : ((await fetchIssue(issueNumber)).body ?? "");
    const { packet, missing, repeated } = readPacket(body);
    let complete = report(
      lint(packet, missing, repeated, config, pathIn(repoRoot), detected.manager),
    );
    // A #draft-<key> naming no draft, or a #part-<n> left from a split, fails the check.
    const refs = draftRefProblems(
      { file: isIssue ? `#${issueNumber}` : target, body },
      draftExists,
    );
    for (const p of refs) io.out(`✗ ${p}`);
    if (refs.length) complete = false;
    // The repository's issue template only warns: it never changes check's exit code.
    const templateFile = path.join(repoRoot, TEMPLATE_PATH);
    if (!existsSync(templateFile))
      io.out(
        `! the repository has no factory issue template (${TEMPLATE_PATH}); zymase init writes it`,
      );
    else {
      const drift = templateDrift(readFileSync(templateFile, "utf8"));
      if (drift)
        io.out(
          `! the repository's issue template (${TEMPLATE_PATH}) differs from the packet's sections: ${drift}; zymase init --force rewrites it`,
        );
    }
    return complete ? 0 : 1;
  }

  if (command === "post") {
    logged.details.file = path.relative(repoRoot, path.resolve(target));
    /** @type {number[]} the issues posted or updated, for the action log */
    const postedIssues = [];
    logged.details.issues = postedIssues;
    const d = readDraft(readFileSync(target, "utf8"));
    logged.bundle = d.bundle ?? null;
    logged.issue = d.issue ?? null;
    const key = path.basename(target, ".md");
    /** @type {string[]} */
    const problems = [];
    if (!d.title) problems.push(`${target} has no "# Title" line`);
    if (!report(lint(d.packet, d.missing, d.repeated, config, pathIn(repoRoot), detected.manager)))
      problems.push(`${target}: ${d.missing.map((m) => `"${m}"`).join(", ")} empty`);
    problems.push(...draftRefProblems({ file: target, body: d.body }, draftExists));
    if (problems.length) {
      for (const p of problems) io.err(p);
      io.err("not posted: fix the draft first");
      return 1;
    }
    /** @type {Map<string, number>} each draft's issue, by key, from the drafts whose markers name one */
    const numbers = new Map();
    /** @type {{ file: string, key: string, issue: number | null, body: string }[]} */
    const drafts = [];
    for (const name of existsSync(packetsDir) ? readdirSync(packetsDir) : []) {
      if (!name.endsWith(".md") || name.endsWith(".body.md")) continue;
      const file = path.join(packetsDir, name);
      const read = readDraft(readFileSync(file, "utf8"));
      const k = name.slice(0, -".md".length);
      drafts.push({ file, key: k, issue: read.issue, body: read.body });
      if (read.issue) numbers.set(k, read.issue);
    }
    // A blocker that is still a draft is not an error: its placeholder stays in the issue
    // until that draft is posted, and posting it fills the placeholder in.
    for (const k of draftRefs(d.packet["Blocked by"] ?? ""))
      if (!numbers.has(k))
        io.out(
          `! ${target} is blocked by ${k}, which is not posted yet; #draft-${k} stays in its issue until it is`,
        );
    // A draft with no bundle ID (made before drafts carried one, or by hand) gets one first,
    // written into its marker; the ID stays local, and the posted body is the same as before.
    const bundle =
      d.bundle ??
      draftBundle(repoRoot, {
        first: target,
        ideaFile: path.join(ideasDir, path.basename(target)),
        issue: d.issue,
      });
    logged.bundle = bundle;
    if (!d.bundle) writeFileSync(target, withBundle(readFileSync(target, "utf8"), bundle));
    addToBundle(repoRoot, bundle, "packets", path.relative(repoRoot, path.resolve(target)));
    await gh(
      "label",
      "create",
      "factory",
      "-R",
      await repo(),
      "--force",
      "--color",
      "5319e7",
      "--description",
      "A task packet for factory",
    );
    const bodyFileOf = (/** @type {string} */ file) => `${file.replace(/\.md$/, "")}.body.md`;
    const bodyFile = bodyFileOf(target);
    writeFileSync(bodyFile, withFooter(resolveDrafts(d.body, numbers)));
    if (d.issue) {
      await gh(
        "issue",
        "edit",
        String(d.issue),
        "-R",
        await repo(),
        "--title",
        d.title,
        "--body-file",
        bodyFile,
        "--add-label",
        "factory",
      );
      postedIssues.push(d.issue);
      addToBundle(repoRoot, bundle, "issues", d.issue);
      io.out(
        `updated https://github.com/${await repo()}/issues/${d.issue} (its earlier text is in the issue's edit history)`,
      );
      return 0;
    }
    const url = (
      await gh(
        "issue",
        "create",
        "-R",
        await repo(),
        "--title",
        d.title,
        "--body-file",
        bodyFile,
        "--label",
        "factory",
      )
    ).trim();
    const number = Number(/\/issues\/(\d+)/.exec(url)?.[1]);
    if (!number) {
      io.err(`! could not read the new issue's number from "${url}"; ${target} is unchanged`);
      io.out(`opened ${url}`);
      return 1;
    }
    postedIssues.push(number);
    logged.issue = number;
    addToBundle(repoRoot, bundle, "issues", number);
    // Posting the draft again updates this issue rather than opening another.
    writeFileSync(target, withIssue(readFileSync(target, "utf8"), number));
    io.out(`opened ${url}`);
    // Each posted draft that names this one as #draft-<key> gets the new number in its issue.
    numbers.set(key, number);
    for (const other of drafts) {
      if (!other.issue || other.key === key || !draftRefs(other.body).includes(key)) continue;
      const file = bodyFileOf(other.file);
      writeFileSync(file, withFooter(resolveDrafts(other.body, numbers)));
      await gh("issue", "edit", String(other.issue), "-R", await repo(), "--body-file", file);
      io.out(`filled in #draft-${key} in https://github.com/${await repo()}/issues/${other.issue}`);
    }
    return 0;
  }

  // draft and revise
  /**
   * The idea file a draft's target names, when it is an existing `.md` file under
   * .factory/ideas/: its text is the description and its name the draft's key.
   */
  const ideaFile =
    command === "draft" &&
    !isIssue &&
    target.endsWith(".md") &&
    path.dirname(path.resolve(target)) === ideasDir &&
    existsSync(path.resolve(target))
      ? path.resolve(target)
      : null;
  const description = ideaFile ? withoutBundleLine(readFileSync(ideaFile, "utf8")).trim() : target;
  /** @type {{ number: number, title: string, body: string, url: string, comments?: import("./factory.mjs").IssueComment[] } | null} */
  let issue = null;
  /** @type {string} */
  let draftPath;
  /** @type {string | null} */
  let resumeId = null;
  /** The key of the draft revise works on: its file name without .md. */
  let reviseKey = "";
  /** How revise names its draft: the issue for a numbered draft, the key otherwise. */
  const reviseName = () => (/^\d+$/.test(reviseKey) ? `#${reviseKey}` : reviseKey);
  /** What to run when revise cannot resume the draft's session. */
  const redraftHint = () =>
    `draft it again with zymase draft ${/^\d+$/.test(reviseKey) ? `${reviseKey} ` : ""}--force`;
  if (command === "revise") {
    // The draft is named by its issue number, its file in .factory/packets/ or its key.
    if (isIssue) draftPath = path.join(packetsDir, `${issueNumber}.md`);
    else if (target.endsWith(".md")) {
      draftPath = path.resolve(target);
      if (path.dirname(draftPath) !== packetsDir || draftPath.endsWith(".body.md")) {
        io.err(`${shown(draftPath)} is not a draft file in ${shown(packetsDir)}`);
        return 1;
      }
    } else draftPath = path.join(packetsDir, `${target}.md`);
    reviseKey = path.basename(draftPath, ".md");
    const numbered = /^\d+$/.test(reviseKey);
    if (!existsSync(draftPath)) {
      io.err(
        `${draftPath} does not exist; draft it first with zymase draft ${numbered ? reviseKey : "<issue, idea file or description>"}`,
      );
      return 1;
    }
    const sessionLog = draftPath.replace(/\.md$/, ".jsonl");
    resumeId = existsSync(sessionLog) ? lastSessionId(readFileSync(sessionLog, "utf8")) : null;
    if (!resumeId) {
      io.err(`no drafting session to resume in ${sessionLog}; ${redraftHint()}`);
      return 1;
    }
  } else {
    issue = isIssue ? await fetchIssue(issueNumber) : null;
    const key = issue
      ? String(issue.number)
      : ideaFile
        ? path.basename(ideaFile, ".md")
        : draftKey(target);
    mkdirSync(packetsDir, { recursive: true });
    draftPath = path.join(packetsDir, `${key}.md`);
    if (existsSync(draftPath) && !opts.force) {
      io.err(`${draftPath} exists; edit it, or pass --force to draft it again`);
      return 1;
    }
  }

  const template = readFileSync(path.join(repoRoot, ".github/ISSUE_TEMPLATE/factory.yml"), "utf8");
  // The drafting session's rules: what each section must say (Why naming the code and the
  // spec, Scope's e2e tests, the files whose change always escalates (from the station's own
  // rules, escalatingSummary, so the two cannot drift apart) and Scope's search of the workspace:* packages for renamed or removed
  // names, of the readers of a shared table or defaults object the change edits and of every
  // caller of an export whose name, fields or arguments it changes, searching with a regex
  // flavour that has word boundaries (the Grep tool or git grep -P, never \b with -E, which
  // matches nothing on macOS) and following up a broad search's hit by reading the file, updating
  // an exact expected value not counting as loosening a test, Non-goals leaving operator steps
  // to the operator), going back over every file and test its searches turned up before it
  // answers and asking about what it could not follow up, the one-line question format,
  // and when to answer with several packets, each its own draft and bundle, including the first
  // replacing an existing issue's text.
  const rules = `You draft task packets: each a GitHub issue written so that a headless coding session (\`zymase build\`) can work it alone, and can stop without a change when it should. You do not fix anything. Read CLAUDE.md, the specs it names and the code before you write.

The packet's sections and what each must say are in this issue template:

${template}

For each section:
- What happens: keep the reporter's words where they are clear; describe behaviour from the user's or caller's side.
- Why: the cause, naming the file and the route or function, and the spec section (accounts/API.md or similar) that records the current behaviour. Read the code to find it; do not guess.
- Suggested fix: the code change, then the spec update when behaviour a spec records changes, and the e2e tests under e2e/tests/ that check that behaviour (find them with \`git grep -P\` or the Grep tool on the route or the spec section's name).
- Scope: the files and directories the change may touch, each as a path from the repository root in backticks (a directory may end in \`/\`, and \`*\` works as in a glob). The station escalates a run that changes a file outside them, so include the spec, test and generated files the change will touch, the e2e tests among them.
  A change to any of these always escalates, so a run that needs one cannot end in PR_READY: ${escalatingSummary(config, detected.manager)}. Write the packet so the change does not need them; when it cannot avoid one, say so in Non-goals or in "questions".
  That includes existing tests the change would break, not only the tests it adds. For each behaviour the change alters (a command's exit status, its output, what it fetches, writes or calls), \`git grep\` the tests (with a word-boundary flavour, as below) for the command, option, function and message, CLI tests that spawn the program included, and read each match's setup as well as its assertions: a stand-in checkout, remote or PATH that the new behaviour needs and the setup lacks breaks the test too. Add each file such a test is in to Scope, and say in the Suggested fix how its setup changes. Never plan to loosen or delete an assertion: if the change cannot pass a test without that, put it in "questions". Changing an exact expected value (a \`toEqual\` on a whole object, say) to the behaviour the packet asks for, such as a default it changes or a field it adds, is not loosening it: name each such expectation and its new value in the Suggested fix. Before the packet states what the code does today (that a command writes nothing, say), check it in the code, and do not write a test expectation that today's code already fails for reasons outside the change.
  A change that adds, renames or removes an entry in a shared table, list or defaults object (a fields list, an options table, a defaults map) reaches every reader of it, not only the code the change is about. \`git grep\` (with a word-boundary flavour, as below) for the table's name and for each place that takes from it, including code that filters, spreads, maps or copies it, read each match, and add each reader that the change alters, and the tests that check it, to Scope. Say in the Suggested fix what changes there.
  A change that removes or renames an export, or a field or argument of what an export returns or takes, reaches every caller. Search for the export's name (\`readDraft\`, say), read each match, and add each caller that reads the changed field or passes the changed argument, and the tests that check it, to Scope. Matching the field's text (\`.part\`) is not enough: it misses destructuring, spreads and fields passed on under another name.
  Code in an app often takes its types, schemas or components from the workspace packages under \`packages/\` that its \`package.json\` lists as \`workspace:*\`. For each app or package in Scope, read that list, and search each listed package's \`src/\` for every name, field, enum value, route or label the change renames, removes or changes. Search case-insensitively for the bare word too (for example \`project\`, not only \`/api/projects\`), since a package spells it as identifiers (\`projectId\`, \`ProjectSummarySchema\`, \`"project-renamed"\`). Add every package with a match to Scope, its tests included, and say in the Suggested fix what changes there. Check that each search ran: a zsh glob error such as \`no matches found\` means it did not, so quote globs (\`--include='*.ts'\`). Search with a regex flavour that has word boundaries: the Grep tool (ripgrep), or \`git grep -P\`. Never use \`\\b\`, \`\\w\` or \`\\s\` with \`git grep -E\` or \`grep -E\`: on macOS they match nothing and give no error. Follow up a hit from a broad search by reading the file at that line, not by running a narrower search, which can miss for the reasons above.
- Non-goals: what must not change, including nearby problems to leave alone. Operator steps (\`pnpm register-client\` for a new app) are left to the operator after the PR, before the merge: do not ask the session to run them, and do not make their being pending, or a failing \`operator-steps\` CI job, a reason to escalate.
- Reproduction: a command in backticks that fails on this checkout today, and what it shows. Run it and report what it did in "reproduced". If no existing test covers it, describe the test to write first and the command that runs it, and answer "not run". Chromium cannot launch here, so a pnpm e2e reproduction is "not run".
- Validation: the commands, in backticks, that prove it done beyond lint, typecheck and test. After the session claims PR_READY the station runs each \`pnpm\` test, lint, typecheck or check command in backticks under Reproduction and Validation (plain words, no quotes, pipes or <placeholders>), so they must pass once the change is made; \`pnpm e2e\` is left to CI.
- No-op rules: conditions (if …, when …) under which the session should stop without a change, such as the reproduction passing.
- Blocked by: only issues the description names as having to land first, and the other packets of this answer this one waits for, as \`#part-<n>\` (n being that packet's place in "packets", counted from 1), which zymase rewrites to the draft's placeholder; only earlier packets go under Blocked by. Otherwise empty.
- Found by: the reporter's provenance if given; otherwise say it was drafted with \`zymase draft\` and from what.

The issue's images, from its body and its comments, or the idea's images, are listed at the end of the prompt as files. Open each with the Read tool before you draft.

Before you answer, go back over every file and test your searches turned up. Each one is in Scope and the Suggested fix, or the packet says why the change leaves it alone. If you are running short of budget or turns, answer anyway, and add each match you have not followed up to "questions" (for example: "\`ui/src/work.mjs\` reuses revise's fields; does it change?") rather than leaving it out.

Where a section needs a product decision the description does not make, write your best reading in the section and add the decision to "questions". Put each question on one line so it can be answered briefly: as a question to answer yes or no, or with the choices labelled inline as (a) …, (b) … (or 1. …, 2. …), and end it by naming the answer or option the draft assumes, as in "(the draft assumes (a))". Do not invent requirements.

Answer with the packets in "packets":
- Every packet must merge on its own and leave main green: lint, typecheck and test pass after it alone.
- Answer with more than one packet only when the idea is really several ideas, whether they land in series or in parallel; otherwise answer with one packet. Each packet is complete on its own, with its own Scope, Reproduction (run each one) and Validation, and its Non-goals name the other packets' changes.
- Each packet becomes its own draft and bundle, revised, checked, posted and built on its own.
- Any order between packets goes under Blocked by, as \`#part-<n>\`; list blockers first. Elsewhere a packet may name another as \`#part-<n>\` too.
- For an existing issue, the first packet replaces that issue's text, so make it the change closest to the issue's title; each other packet opens a new issue, and its Found by names that issue (#<number>).
- "questions" are shared by all the packets.`;

  // The draft's images: downloaded for a draft of an issue, copied from .factory/ideas/<key>.images/
  // for a draft of an idea file, and listed and passed again to revise. Local images are references
  // for these sessions only; post never uploads them.
  const imagesDir = imagesDirFor(draftPath);
  const images = issue
    ? await downloadIssueImages(issueImages(issue.body, issue.comments ?? []), imagesDir)
    : [];
  /** @type {string[]} the idea's images, copied beside the draft */
  let ideaImages = [];
  if (ideaFile) {
    const from = imagesDirFor(ideaFile);
    const copied = copyLocalImages(from, imagesDir);
    ideaImages = copied.files;
    for (const name of copied.skipped)
      io.err(`! ${shown(path.join(from, name))} is larger than 10 MB; not shown to the session`);
    if (ideaImages.length)
      io.err(
        `using ${ideaImages.length} image${ideaImages.length === 1 ? "" : "s"} from ${shown(from)}${path.sep} as references for drafting; they are not uploaded to GitHub`,
      );
  }
  /** The images in the draft's images directory, which revise lists in its prompt. */
  const draftImages = command === "revise" ? listLocalImages(imagesDir) : [];
  const imagesShown = issue
    ? images.length > 0
    : ideaFile
      ? ideaImages.length > 0
      : draftImages.length > 0;

  // The session reads this checkout as it is: warn when it is behind origin/main, once per command.
  const fresh = await checkoutBehind(repoRoot);
  if ("error" in fresh)
    io.err(
      `! could not fetch origin main (${fresh.error}); the session reads this checkout as it is`,
    );
  else if (fresh.behind > 0)
    io.err(
      `! this checkout is ${fresh.behind} commit${fresh.behind === 1 ? "" : "s"} behind origin/main, so the session may read out-of-date rules and code; update it with git pull`,
    );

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
    // Hooks and project MCP servers off, as in builds (packetSessionSettings()).
    "--settings",
    packetSessionSettings(),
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
    ...(opts.effort ? ["--effort", opts.effort] : []),
    // A revise forks the session it resumes, so drafts whose logs are copies of one log
    // (siblings) never mix their conversations.
    ...(command === "revise" ? ["--fork-session"] : []),
  ];

  const log = draftPath.replace(/\.md$/, ".jsonl");
  const interactive = io.interactive && opts.ask;
  /** Where each session turn sends its events and its progress lines. */
  const sessionIo = { onEvent: io.onEvent, err: io.err, signal: io.signal };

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
      ? (readDraft(readFileSync(draftPath, "utf8")).issue ??
        (/^\d+$/.test(reviseKey) ? Number(reviseKey) : undefined))
      : issue?.number;

  // The bundle the draft belongs to: its own ID when it has one (revise, draft --force), else
  // its idea's or its issue's, else a new one. Its session log and images are stamped with it
  // before any session runs, and every artifact is added to the bundle's record. The log's
  // stamp is written once: a session resumed from the log finds it there and skips it. An
  // images directory that is gone (none this time) is taken out of the record.
  const bundle = draftBundle(repoRoot, {
    first: draftPath,
    ideaFile: ideaFile ?? path.join(ideasDir, path.basename(draftPath)),
    issue: markerIssue ?? null,
    description: command === "draft" && !issue && !ideaFile ? target : null,
  });
  /** A path as the bundle's record holds it, from the checkout's root. */
  const recorded = (file) => path.relative(repoRoot, file);
  const logText = existsSync(log) ? readFileSync(log, "utf8") : "";
  if (!logText.split("\n").some((line) => isLogStamp(line)))
    writeFileSync(log, `${sessionLogStamp(bundle)}\n${logText}`);
  addToBundle(repoRoot, bundle, "logs", recorded(log));
  if (existsSync(imagesDir)) {
    writeFileSync(path.join(imagesDir, ".zymase-bundle"), `${bundle}\n`);
    addToBundle(repoRoot, bundle, "images", recorded(imagesDir));
  } else removeFromBundle(repoRoot, bundle, "images", recorded(imagesDir));

  // The session starts now: the action log gets `draft-started` or `revise-started`, and
  // packetCommand() writes the matching `-finished` entry with the exit code.
  Object.assign(logged, {
    started: true,
    bundle,
    issue: markerIssue ?? null,
    details: { file: recorded(draftPath) },
  });
  recordAction(repoRoot, {
    action: `${command}-started`,
    ...actionVia(io),
    bundle,
    issue: markerIssue ?? null,
    details: { file: recorded(draftPath) },
  });

  /**
   * The siblings this command made: the drafts of the answer's packets after the first, in
   * answer order, each a draft and bundle of its own. A later round keeps each one's file,
   * bundle and issue.
   * @type {{ file: string, bundle: string }[]}
   */
  const siblings = [];

  /** The drafts this command wrote, in answer order: the draft, then the siblings it made. */
  const draftFiles = () =>
    [draftPath, ...siblings.map((s) => s.file)].filter((file) => existsSync(file));

  /** The drafts this command wrote as they stand now, for a prompt. */
  function draftText() {
    const files = draftFiles();
    if (files.length === 1) return readFileSync(files[0], "utf8");
    return files
      .map((file) => `--- ${recorded(file)} ---\n\n${readFileSync(file, "utf8")}`)
      .join("\n\n");
  }

  /**
   * The idea a sibling is drafted from, kept on its record as `from` for history only: the
   * draft's record's idea, else the one `draftBundle` would have given it.
   * @returns {import("./bundle.mjs").BundleIdea | null}
   */
  function siblingFrom() {
    const idea = readBundle(repoRoot, bundle)?.idea;
    if (idea) return idea;
    if (markerIssue) return { issue: markerIssue };
    if (ideaFile) return { file: recorded(ideaFile) };
    if (command === "draft" && !issue) return { description: target };
    return null;
  }

  /**
   * A new sibling of the draft: the lowest n ≥ 2 whose `<key>-<n>.md`, `.jsonl` and `.images`
   * do not exist, with a bundle of its own (`idea` null, `from` its idea), a copy of the
   * draft's session log stamped with that bundle, and a copy of the draft's images directory
   * when there is one. Revise resumes the copied log with --fork-session, so siblings never
   * mix conversations.
   * @returns {{ file: string, bundle: string }}
   */
  function newSibling() {
    const base = draftPath.replace(/\.md$/, "");
    let n = 2;
    while ([".md", ".jsonl", ".images"].some((ext) => existsSync(`${base}-${n}${ext}`))) n++;
    const file = `${base}-${n}.md`;
    const id = createBundle(repoRoot, { idea: null, from: siblingFrom() }).id;
    addToBundle(repoRoot, id, "packets", recorded(file));
    const copy = `${base}-${n}.jsonl`;
    const text = existsSync(log) ? readFileSync(log, "utf8") : "";
    const lines = text.split("\n").filter((line) => !isLogStamp(line));
    writeFileSync(copy, [sessionLogStamp(id), ...lines].join("\n"));
    addToBundle(repoRoot, id, "logs", recorded(copy));
    if (existsSync(imagesDir)) {
      const dir = `${base}-${n}.images`;
      cpSync(imagesDir, dir, { recursive: true });
      writeFileSync(path.join(dir, ".zymase-bundle"), `${id}\n`);
      addToBundle(repoRoot, id, "images", recorded(dir));
    }
    return { file, bundle: id };
  }

  /**
   * Deletes a sibling this command made: its draft, log copy, images copy and record.
   * @param {{ file: string, bundle: string }} sibling
   */
  function dropSibling({ file, bundle: id }) {
    const base = file.replace(/\.md$/, "");
    for (const f of [file, `${base}.jsonl`, bundleFile(repoRoot, id)])
      if (existsSync(f)) unlinkSync(f);
    rmSync(`${base}.images`, { recursive: true, force: true });
  }

  /**
   * Writes each packet of the session's answer to its own draft: the first to the draft
   * file, keeping its bundle and the issue its marker names; each other one to a sibling
   * (`newSibling`), the one this command made in an earlier round when there is one, keeping
   * its file, bundle and issue. Each `#part-<n>` naming packet n of the answer becomes
   * `#<issue>` when that packet's draft names an issue, else `#draft-<its key>`; one outside
   * the answer is left for check to report. Of the siblings this command made beyond the
   * answer, deletes those not posted and keeps and warns about those that were, leaving their
   * issues as they are. Drafts from earlier commands are never touched.
   * @param {{ title: string, sections: Record<string, string> }[]} packets
   */
  function writeDraft(packets) {
    while (siblings.length < packets.length - 1) siblings.push(newSibling());
    for (const s of siblings.splice(packets.length - 1)) {
      const posted = existsSync(s.file) ? readDraft(readFileSync(s.file, "utf8")).issue : null;
      if (posted)
        io.out(
          `! ${s.file} was posted as #${posted} and is not in the revised answer; the file and the issue are left as they are`,
        );
      else dropSibling(s);
    }
    const drafts = packets.map((packet, i) => {
      const file = i === 0 ? draftPath : siblings[i - 1].file;
      const posted = existsSync(file) ? readDraft(readFileSync(file, "utf8")).issue : null;
      return {
        packet,
        file,
        bundle: i === 0 ? bundle : siblings[i - 1].bundle,
        issue: posted ?? (i === 0 ? (markerIssue ?? null) : null),
      };
    });
    /** @param {string} text */
    const placeholders = (text) =>
      text.replace(/#part-(\d+)\b/g, (ref, n) => {
        const d = drafts[Number(n) - 1];
        return !d ? ref : d.issue ? `#${d.issue}` : `#draft-${path.basename(d.file, ".md")}`;
      });
    for (const d of drafts) {
      const sections = Object.fromEntries(
        Object.entries(d.packet.sections ?? {}).map(([k, v]) => [k, placeholders(String(v ?? ""))]),
      );
      writeFileSync(
        d.file,
        renderDraft({
          title: placeholders(d.packet.title),
          sections,
          bundle: d.bundle,
          issue: d.issue,
        }),
      );
      addToBundle(repoRoot, d.bundle, "packets", recorded(d.file));
    }
  }

  let result;
  // A session's total_cost_usd carries on across --resume, so this command's cost is each
  // session's latest total; a revise starts from the total of the draft session it resumes,
  // which the bundle already counts, so it counts only what it adds.
  let costs = sessionCosts();
  if (command === "revise") {
    if (resumeId && existsSync(log))
      costs = sessionCosts(
        new Map([[resumeId, sessionTotal(readFileSync(log, "utf8"), resumeId)]]),
      );
    const prompt = `The owner commented on the draft. Revise the draft so it follows this comment, and fold what it decides into the section it belongs to, so the packet reads on its own without this exchange.

Comment: ${comment}

The draft as it stands now, which may hold the owner's own edits; keep them:

${draftText()}

Answer with the revised draft as one packet in "packets", in the same shape as before. Answer with more than one packet only when the comment asks for a split: each other packet becomes a new draft and bundle of its own. In "questions", list only decisions that this comment opens and that you cannot make. Rerun a Reproduction only if you changed it.${
      draftImages.length
        ? `\n\nThe draft's images directory holds ${draftImages.length} image${draftImages.length === 1 ? "" : "s"}; open with the Read tool any you have not seen yet:\n${draftImages.map((file) => `- ${file}`).join("\n")}`
        : ""
    }`;
    io.err(`revising ${reviseName()} with your comment; session log ${log}`);
    result = await runSession({
      ...sessionIo,
      args,
      prompt,
      cwd: repoRoot,
      log,
      resumeId: resumeId ?? undefined,
    });
  } else {
    const note = issue ? imagesNote(images) : localImagesNote(ideaImages);
    const seed = issue
      ? `Draft the task packets for GitHub issue #${issue.number}: ${issue.title}\n${issue.url}\n\n${issue.body ?? ""}${note ? `\n\n${note}` : ""}`
      : `Draft the task packets for a new issue described as:\n\n${description}${note ? `\n\n${note}` : ""}`;
    io.err(
      `drafting ${issue ? `#${issue.number}` : ideaFile ? `the idea ${shown(ideaFile)}` : `"${target}"`} on this checkout; session log ${log}`,
    );
    result = await runSession({ ...sessionIo, args, prompt: seed, cwd: repoRoot, log });
  }
  costs.add(result);
  let ms = result?.duration_ms ?? 0;
  const asked = new Set();
  const rounds = 5;

  for (let round = 1; ; round++) {
    const answer = answerFrom(result);
    if (!answer) {
      io.err(
        `the session ended without a draft${result?.subtype ? ` (${result.subtype})` : ""}; see ${log}${
          command === "revise" ? `, or ${redraftHint()}` : ""
        }`,
      );
      return 1;
    }
    const packets = answer.packets;
    writeDraft(packets);
    for (const [i, packet] of packets.entries()) {
      const file = i === 0 ? draftPath : siblings[i - 1].file;
      io.out(packets.length > 1 ? `\ndraft: ${file}\n  ${packet.title}` : `\ndraft: ${file}`);
      io.out(`reproduction: ${packet.reproduced}`);
      if (packet.reproduction_output)
        io.out(
          packet.reproduction_output
            .trim()
            .split("\n")
            .slice(-15)
            .map((l) => `  ${l}`)
            .join("\n"),
        );
      if (packet.reproduced === "passes")
        io.out(
          "! the reproduction passes on this checkout: check the issue is still real before posting",
        );
    }
    if (packets.length > 1)
      io.out(`\nthe session drafted ${packets.length} packets, each its own bundle`);

    const canResume = Boolean(interactive && round <= rounds && result?.session_id);
    const questions = (answer.questions ?? []).filter((q) => !asked.has(q));
    if (!questions.length) break;
    if (!canResume) {
      io.out("\nquestions for you (the draft holds a guess for each):");
      for (const q of questions) io.out(`  - ${q}`);
      break;
    }
    for (const q of questions) asked.add(q);
    const answers = await io.ask(questions);
    const given = answers.filter(({ a }) => a);
    if (!given.length) break;

    const followUp = `The owner answered your questions. Revise the drafts so every packet follows these answers, and fold each decision into the section it belongs to, so each packet reads on its own without this exchange. An answer may be a bare yes or no, or an option's letter or number, optionally followed by comments that qualify it: read the label against the question's options, and apply the comments too.

${answers.map(({ q, a }) => `Q: ${q}\nA: ${a || "(no answer: keep your guess)"}`).join("\n\n")}

The drafts as they stand now, which may hold the owner's own edits; keep them:

${draftText()}

Answer with every packet in the same shape and order as before. In "questions", list only decisions that these answers open and that you cannot make; do not repeat a question above, answered or not. Rerun a Reproduction only if you changed it.`;
    io.err("\nrevising the draft with your answers");
    result = await runSession({
      ...sessionIo,
      args,
      prompt: followUp,
      cwd: repoRoot,
      log,
      resumeId: result.session_id,
    });
    costs.add(result);
    ms += result?.duration_ms ?? 0;
  }
  io.close?.();

  const written = draftFiles();
  for (const file of written) {
    const read = readDraft(readFileSync(file, "utf8"));
    io.out(`\n${file}`);
    report(
      lint(read.packet, read.missing, read.repeated, config, pathIn(repoRoot), detected.manager),
    );
  }
  if (!opts.post)
    for (const file of written)
      io.out(`\nedit the draft, then: zymase post ${path.relative(process.cwd(), file)}`);
  const cost = costs.total();
  io.out(`session cost (estimated at API prices): $${cost.toFixed(2)}`);
  // The bundle keeps what drafting took: a draft (--force included) starts the totals again,
  // a revise adds what it added to the session it resumed (its latest total less the total it
  // resumed from, which the bundle already counts), and its turns' time. Siblings' bundles
  // record no draft cost: it stays on the first packet's bundle.
  const before = command === "revise" ? readBundle(repoRoot, bundle)?.draft : null;
  setBundleDraft(repoRoot, bundle, {
    cost: (before?.cost ?? 0) + cost,
    ms: (before?.ms ?? 0) + ms,
  });
  if (!opts.post) return 0;
  // --post: post each draft this command wrote, in answer order, as `zymase post <draft>`
  // would, each with its own action log entry; the exit code is the highest.
  let code = 0;
  for (const file of written) {
    io.out(`\nposting ${path.relative(process.cwd(), file)}`);
    const posted = await packetCommand(
      { command: "post", target: file, comment: "", opts: { yes: true } },
      io,
    );
    code = Math.max(code, posted);
  }
  return code;
}
