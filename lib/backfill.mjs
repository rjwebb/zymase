// @ts-check
/**
 * Backfilling bundles: giving the local ideas, drafts, session logs and build
 * runs made before bundle IDs a bundle of their own. `zymase backfill` runs
 * it, as `backfillCommand`.
 *
 * Each local idea with no bundle line gets one at its end
 * (`<!-- zymase-bundle <id> -->`, as `zymase idea` writes): the bundle its
 * draft's marker or session log's stamp already names, else a new one; the
 * record's idea is the file (set on a record with no idea). Each draft with no bundle ID in its marker takes, for its
 * split (the parts under part 1's key), the first ID found: a part already
 * stamped, its idea's (`.factory/ideas/<key>.md`), or the bundle holding one
 * of its issues; else a new bundle, whose idea is the issue its key or its
 * parts name. The ID is written into the draft's marker, and the record lists
 * the draft, its issue and its session log (`<key>.jsonl`, which is stamped as
 * drafting stamps it). Each run with no bundle in its result.json is listed
 * in the record of the bundle holding its issue, minting one whose idea is
 * that issue when there is none, as `zymase build` does; result.json is left
 * as it is. Branches, worktrees, PRs and images are not looked for.
 *
 * A new record's `created` is the time of the backfill.
 *
 * Nothing goes to GitHub. Running it again finds nothing to do, and a dry run
 * writes nothing and says what it would do (`backfillCommand` prints a line
 * per artifact, "would stamp"/"would list" for "stamped"/"listed", and ends
 * with `zymase backfill: dry run, <n> changes; nothing written`).
 *
 * A backfill that is not a dry run records `backfilled` in the action log,
 * .factory/log/actions.db (lib/log.mjs), with the bundles it made (`made`)
 * and the number of changes; a dry run records nothing.
 *
 * After giving artifacts their bundles, `backfillCommand` imports past work
 * into the action log (`importPast` in lib/log.mjs: dates from bundle
 * records, run directories and file times, each entry once) and prints
 * `zymase backfill: imported <n> past actions into the action log`. A dry run
 * prints `zymase backfill: would import <n> past actions into the action log`
 * and writes no log. A failed import prints an error and the exit status
 * stays 0.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  addToBundle,
  bundleForIssue,
  bundleLine,
  bundleOf,
  createBundle,
  isBundleId,
  listBundles,
  newBundleId,
  readBundle,
  setBundleIdea,
} from "./bundle.mjs";
import { checkoutRoot } from "./factory.mjs";
import { importPast, LOG_PATH, queryLog, recordAction } from "./log.mjs";
import { isLogStamp, readDraft, sessionLogStamp, withBundle } from "./packet.mjs";

/**
 * A draft's key: part 1's file name without `.md` (`<key>-<n>.md` is part n).
 * @param {string} file
 * @param {number} part
 */
const keyOf = (file, part) =>
  file.replace(part > 1 ? new RegExp(`(?:-${part})?\\.md$`) : /\.md$/, "");

/**
 * @typedef {{ kind: "idea" | "draft" | "log" | "run", file: string, bundle: string, minted: boolean }} BackfillStep
 */

/**
 * Gives every local artifact with no bundle one (see the top of this file).
 * Resolves with what it did, or with `dryRun` what it would do, in order.
 * @param {string} repoRoot
 * @param {{ dryRun?: boolean }} [opts]
 * @returns {BackfillStep[]}
 */
export function backfillBundles(repoRoot, { dryRun = false } = {}) {
  const factory = path.join(repoRoot, ".factory");
  const rel = (/** @type {string} */ file) => path.relative(repoRoot, file);
  const list = (/** @type {string} */ dir) =>
    existsSync(dir)
      ? readdirSync(dir).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      : [];
  /** @type {BackfillStep[]} */
  const steps = [];
  // In a dry run nothing is written, so the bundles it would mint are kept here.
  /** @type {Map<number, string>} */
  const mintedForIssue = new Map();

  /** @param {import("./bundle.mjs").BundleIdea | null} idea */
  const mint = (idea) => {
    const id = dryRun ? newBundleId() : createBundle(repoRoot, { idea }).id;
    if (idea && "issue" in idea) mintedForIssue.set(idea.issue, id);
    return id;
  };
  /** @param {number} n */
  const bundleOfIssue = (n) => mintedForIssue.get(n) ?? bundleForIssue(repoRoot, n);
  /** @param {string} id @param {import("./bundle.mjs").BundleList} field @param {string | number} value */
  const add = (id, field, value) => {
    if (!dryRun) addToBundle(repoRoot, id, field, value);
    if (typeof value === "number") mintedForIssue.set(value, mintedForIssue.get(value) ?? id);
  };

  const packetsDir = path.join(factory, "packets");
  /**
   * The bundle a key's drafts or session log already name, from part 1's
   * marker or the log's stamp: an idea or draft with no ID of its own takes it
   * rather than a new one.
   * @param {string} key
   * @returns {string | null}
   */
  const stampedFor = (key) => {
    const first = path.join(packetsDir, `${key}.md`);
    const fromDraft = existsSync(first) ? readDraft(readFileSync(first, "utf8")).bundle : null;
    if (fromDraft) return fromDraft;
    const log = path.join(packetsDir, `${key}.jsonl`);
    if (!existsSync(log)) return null;
    for (const line of readFileSync(log, "utf8").split("\n")) {
      if (!isLogStamp(line)) continue;
      const id = JSON.parse(line).bundle;
      if (isBundleId(id)) return id.toLowerCase();
    }
    return null;
  };

  // Local ideas.
  const ideasDir = path.join(factory, "ideas");
  /** @type {Map<string, string>} */
  const ideaBundle = new Map();
  for (const name of list(ideasDir).filter((f) => f.endsWith(".md"))) {
    const file = path.join(ideasDir, name);
    const text = readFileSync(file, "utf8");
    const key = name.replace(/\.md$/, "");
    const found = bundleOf(text);
    if (found) {
      ideaBundle.set(key, found);
      continue;
    }
    const stamped = stampedFor(key);
    const id = stamped ?? newBundleId();
    if (!dryRun) {
      writeFileSync(file, `${text.trimEnd()}\n\n${bundleLine(id)}\n`);
      const idea = { file: rel(file) };
      if (!readBundle(repoRoot, id)) createBundle(repoRoot, { id, idea });
      else setBundleIdea(repoRoot, id, idea);
    }
    ideaBundle.set(key, id);
    steps.push({ kind: "idea", file: rel(file), bundle: id, minted: !stamped });
  }

  // Drafts, by split.
  /** @type {Map<string, { file: string, text: string, draft: ReturnType<typeof readDraft> }[]>} */
  const splits = new Map();
  for (const name of list(packetsDir).filter((f) => f.endsWith(".md") && !f.endsWith(".body.md"))) {
    const file = path.join(packetsDir, name);
    const text = readFileSync(file, "utf8");
    const draft = readDraft(text);
    const key = keyOf(name, draft.part);
    splits.set(key, [...(splits.get(key) ?? []), { file, text, draft }]);
  }
  for (const [key, parts] of splits) {
    parts.sort((a, b) => a.draft.part - b.draft.part);
    const issues = parts.map((p) => p.draft.issue).filter((n) => n !== null);
    let id =
      parts.find((p) => p.draft.bundle)?.draft.bundle ??
      ideaBundle.get(key) ??
      stampedFor(key) ??
      issues.map(bundleOfIssue).find(Boolean) ??
      null;
    let isNew = false;
    if (!id) {
      const issue = /^\d+$/.test(key) ? Number(key) : (issues[0] ?? null);
      id = mint(issue ? { issue } : null);
      isNew = true;
    }
    for (const p of parts) {
      if (p.draft.bundle) continue;
      if (!dryRun) writeFileSync(p.file, withBundle(p.text, id));
      add(id, "packets", rel(p.file));
      if (p.draft.issue) add(id, "issues", p.draft.issue);
      steps.push({ kind: "draft", file: rel(p.file), bundle: id, minted: isNew });
      isNew = false;
    }
    const log = path.join(packetsDir, `${key}.jsonl`);
    if (existsSync(log)) {
      const logText = readFileSync(log, "utf8");
      if (!logText.split("\n").some((line) => isLogStamp(line))) {
        if (!dryRun) {
          writeFileSync(log, `${sessionLogStamp(id)}\n${logText}`);
          addToBundle(repoRoot, id, "logs", rel(log));
        }
        steps.push({ kind: "log", file: rel(log), bundle: id, minted: false });
      }
    }
  }

  // Build runs.
  const runsDir = path.join(factory, "runs");
  // A run any record lists already has its bundle.
  const listed = new Set(listBundles(repoRoot).flatMap((b) => b.runs));
  for (const dir of list(runsDir)) {
    const result = path.join(runsDir, dir, "result.json");
    if (!existsSync(result)) continue;
    /** @type {{ bundle?: string | null, issue?: { number?: number } | null }} */
    let r;
    try {
      r = JSON.parse(readFileSync(result, "utf8"));
    } catch {
      continue;
    }
    const n = r.issue?.number;
    const runDir = rel(path.join(runsDir, dir));
    if (r.bundle || !n || listed.has(runDir)) continue;
    let id = bundleOfIssue(n);
    const isNew = !id;
    if (!id) id = mint({ issue: n });
    add(id, "runs", runDir);
    steps.push({ kind: "run", file: runDir, bundle: id, minted: isNew });
  }
  if (!dryRun)
    recordAction(repoRoot, {
      action: "backfilled",
      via: "cli",
      details: {
        made: [...new Set(steps.filter((s) => s.minted).map((s) => s.bundle))],
        changes: steps.length,
      },
    });
  return steps;
}

/**
 * The number of entries in the checkout's action log imported from earlier work.
 * @param {string} repoRoot
 */
const countImported = (repoRoot) => queryLog(repoRoot).filter((e) => e.via === "import").length;

/**
 * Runs `zymase backfill` in the checkout the process runs in, and resolves
 * with the exit code: 0, or 1 when the directory is not a checkout.
 * @param {{ dryRun?: boolean }} opts
 * @param {{ out: (text: string) => void, err: (text: string) => void }} [io]
 * @returns {number}
 */
export function backfillCommand(
  { dryRun = false },
  io = { out: (t) => console.log(t), err: (t) => console.error(t) },
) {
  const repoRoot = checkoutRoot(process.cwd());
  if (!repoRoot) {
    io.err(`zymase backfill: ${process.cwd()} is not in a git checkout`);
    return 1;
  }
  // Recording `backfilled` makes the log when there is none, which imports
  // past work then; counting the imported entries before and after counts those too.
  const importedBefore = dryRun ? 0 : countImported(repoRoot);
  const steps = backfillBundles(repoRoot, { dryRun });
  const verb = dryRun ? "would stamp" : "stamped";
  for (const s of steps) {
    const what = s.kind === "run" ? (dryRun ? "would list" : "listed") : verb;
    io.out(`${what} ${s.file} with bundle ${s.bundle}${s.minted ? " (new)" : ""}`);
  }
  if (!steps.length) io.out("zymase backfill: every idea, draft, log and run has a bundle");
  if (dryRun) {
    io.out(
      `zymase backfill: would import ${importPast(repoRoot, { dryRun })} past actions into the action log`,
    );
    if (steps.length) io.out(`zymase backfill: dry run, ${steps.length} changes; nothing written`);
    return 0;
  }
  try {
    importPast(repoRoot);
  } catch (e) {
    io.err(
      `zymase backfill: could not import past work into the action log (${LOG_PATH}): ${/** @type {Error} */ (e).message}`,
    );
  }
  io.out(
    `zymase backfill: imported ${countImported(repoRoot) - importedBefore} past actions into the action log`,
  );
  return 0;
}
