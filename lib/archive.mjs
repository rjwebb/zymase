// @ts-check
/**
 * Archiving a bundle: marking it not planned. `zymase archive` and
 * `zymase unarchive` (bin/zymase.mjs) run it, as `archiveCommand`.
 *
 * Archiving sets the record's `archived` to the time (lib/bundle.mjs), then
 * closes every issue the bundle names, its idea's issue and its `issues`, with
 * `gh issue close <n> --reason "not planned"`. The record is archived first,
 * so a gh failure leaves it archived, and archiving again closes the issues
 * still open; an issue already closed counts as done. Nothing else goes to
 * GitHub: no PR is closed, commented on or relabelled, no issue is commented
 * on or labelled, and no bundle ID is written. Unarchiving sets `archived` to
 * null and calls no gh; it does not reopen the issues archiving closed.
 * Neither deletes or moves a file, branch or worktree. Archiving names an
 * issue with no bundle yet a new bundle whose idea is that issue;
 * unarchiving such an issue is "no bundle" (exit 1). `zymase idea` leaves out
 * a local idea whose bundle is archived.
 *
 * Each archive or unarchive of a bundle records `archived` or `unarchived` in
 * the action log, .factory/log/actions.db (lib/log.mjs), with the bundle ID,
 * its issue, and for archiving the issues it closed (`closed`) and failed to
 * close (`failed`). Target with no bundle records nothing.
 */
import { bundleForIssue, createBundle, readBundle, setBundleArchived } from "./bundle.mjs";
import { checkoutRoot } from "./factory.mjs";
import { recordAction } from "./log.mjs";
import { ghFailure, ghIn, ghRepoName } from "./packet-command.mjs";

/** The error `archiveBundle` throws when the target has no bundle record. */
export class NoBundleError extends Error {}

/**
 * Archives or unarchives the bundle `target` names: a bundle ID, or an issue.
 * An issue with no bundle is given a new one, whose idea is that issue, when
 * archiving; when unarchiving it is no bundle. Throws a `NoBundleError` when
 * there is no bundle.
 * @param {string} repoRoot
 * @param {{ id: string } | { issue: number }} target
 * @param {{ archived: boolean, gh?: import("./packet-command.mjs").Gh, via?: "cli" | "ui" }} opts
 *   `via` is where the action log says it was taken (`cli` by default)
 * @returns {Promise<{ bundle: import("./bundle.mjs").Bundle, closed: number[], errors: { issue: number, error: string }[] }>}
 */
export async function archiveBundle(
  repoRoot,
  target,
  { archived, gh = ghIn(repoRoot), via = "cli" },
) {
  const result = await archiveRun(repoRoot, target, { archived, gh });
  const { bundle, closed, errors } = result;
  recordAction(repoRoot, {
    action: archived ? "archived" : "unarchived",
    via,
    bundle: bundle.id,
    issue:
      "issue" in target
        ? target.issue
        : bundle.idea && "issue" in bundle.idea
          ? bundle.idea.issue
          : null,
    details: archived ? { closed, failed: errors.map((e) => e.issue) } : {},
  });
  return result;
}

/**
 * archiveBundle() without its action log entry.
 * @param {string} repoRoot
 * @param {{ id: string } | { issue: number }} target
 * @param {{ archived: boolean, gh: import("./packet-command.mjs").Gh }} opts
 * @returns {Promise<{ bundle: import("./bundle.mjs").Bundle, closed: number[], errors: { issue: number, error: string }[] }>}
 */
async function archiveRun(repoRoot, target, { archived, gh }) {
  /** @type {string | null} */
  let id;
  if ("id" in target) id = readBundle(repoRoot, target.id) ? target.id : null;
  else {
    id = bundleForIssue(repoRoot, target.issue);
    if (!id && archived) id = createBundle(repoRoot, { idea: { issue: target.issue } }).id;
  }
  const what = "id" in target ? target.id : `#${target.issue}`;
  const bundle = id ? setBundleArchived(repoRoot, id, archived) : null;
  if (!bundle) throw new NoBundleError(`no bundle ${what}`);

  /** @type {number[]} */
  const closed = [];
  /** @type {{ issue: number, error: string }[]} */
  const errors = [];
  if (!archived) return { bundle, closed, errors };

  const idea = bundle.idea && "issue" in bundle.idea ? [bundle.idea.issue] : [];
  const issues = [...new Set([...idea, ...bundle.issues])];
  if (!issues.length) return { bundle, closed, errors };
  /** @type {string} */
  let repo;
  try {
    repo = await ghRepoName(gh);
  } catch (e) {
    const error = ghFailure(e);
    return { bundle, closed, errors: issues.map((issue) => ({ issue, error })) };
  }
  for (const n of issues) {
    try {
      await gh("issue", "close", String(n), "-R", repo, "--reason", "not planned");
      closed.push(n);
    } catch (e) {
      const error = ghFailure(e);
      if (/already closed/i.test(error)) closed.push(n);
      else errors.push({ issue: n, error });
    }
  }
  return { bundle, closed, errors };
}

/**
 * Runs `zymase archive <target>` or `zymase unarchive <target>` in the
 * checkout the process runs in, printing `archived bundle <id>` (or
 * `unarchived bundle <id>`) and `closed #<n> (not planned)` for each issue
 * closed, a failed close on stderr, and resolves with the exit code: 0, or 1 when
 * there is no such bundle, the directory is not a checkout, or a close failed.
 * `target` is a bundle ID or an issue number (123 or #123); bin/zymase.mjs
 * rejects anything else.
 * @param {string} target
 * @param {boolean} archived
 * @param {{ out: (text: string) => void, err: (text: string) => void }} [io]
 * @returns {Promise<number>}
 */
export async function archiveCommand(
  target,
  archived,
  io = { out: (t) => console.log(t), err: (t) => console.error(t) },
) {
  const command = archived ? "archive" : "unarchive";
  const repoRoot = checkoutRoot(process.cwd());
  if (!repoRoot) {
    io.err(`zymase ${command}: ${process.cwd()} is not in a git checkout`);
    return 1;
  }
  const parsed = /^#?\d+$/.test(target)
    ? { issue: Number(target.replace("#", "")) }
    : { id: target.toLowerCase() };
  try {
    const { bundle, closed, errors } = await archiveBundle(repoRoot, parsed, { archived });
    io.out(`${command}d bundle ${bundle.id}`);
    for (const n of closed) io.out(`closed #${n} (not planned)`);
    for (const { issue, error } of errors)
      io.err(`zymase ${command}: could not close #${issue}: ${error}`);
    return errors.length ? 1 : 0;
  } catch (e) {
    if (!(e instanceof NoBundleError)) throw e;
    io.err(`zymase ${command}: ${e.message}`);
    return 1;
  }
}
