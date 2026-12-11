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
 * null and calls no gh; it does not reopen the issues archiving closed. No
 * file, branch or worktree is deleted or moved by either. Ideas, drafts and
 * runs made before bundle IDs have no record and cannot be archived until
 * `zymase backfill` (lib/backfill.mjs) gives them one.
 */
import { bundleForIssue, createBundle, readBundle, setBundleArchived } from "./bundle.mjs";
import { checkoutRoot } from "./factory.mjs";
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
 * @param {{ archived: boolean, gh?: import("./packet-command.mjs").Gh }} opts
 * @returns {Promise<{ bundle: import("./bundle.mjs").Bundle, closed: number[], errors: { issue: number, error: string }[] }>}
 */
export async function archiveBundle(repoRoot, target, { archived, gh = ghIn(repoRoot) }) {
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
    repo = ghRepoName(gh);
  } catch (e) {
    const error = ghFailure(e);
    return { bundle, closed, errors: issues.map((issue) => ({ issue, error })) };
  }
  for (const n of issues) {
    try {
      gh("issue", "close", String(n), "-R", repo, "--reason", "not planned");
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
 * checkout the process runs in, and resolves with the exit code: 0, or 1 when
 * there is no such bundle (for `unarchive`, an issue whose bundle has no
 * record), the directory is not a checkout, or a close failed (its error goes
 * to stderr; the bundle stays archived). `target` is a bundle ID or an issue
 * number (123 or #123); bin/zymase.mjs rejects anything else with exit 2.
 * Prints `archived bundle <id>` (or `unarchived bundle <id>`), then
 * `closed #<n> (not planned)` for each issue closed.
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
