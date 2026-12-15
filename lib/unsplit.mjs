// @ts-check
/**
 * Unsplitting bundles: making each part of a split its own bundle. Before
 * each drafted packet was its own bundle, a draft answer with several packets
 * became one split: part 1 is `.factory/packets/<key>.md`, part n is
 * `<key>-<n>.md`, each marker reading
 * `<!-- factory-packet bundle=<id> issue=<n> part=<n> of=<total> -->`, all
 * sharing one bundle record. `zymase unsplit` runs it, as `unsplitCommand`.
 *
 * The parts are found from `part=`/`of=` in their markers, read here since
 * `readDraft` (lib/packet.mjs) ignores them. Each split (drafts with
 * `of` > 1, by part 1's key) is unsplit like this:
 *
 * - A split with a part whose marker has no bundle ID is skipped, printing
 *   `skipped <key>: run zymase backfill first`.
 * - Part 1 keeps the bundle. Part n > 1 gets a new one, whose record's `idea`
 *   is null and `from` the original's idea, with the original's `archived`.
 * - From the original record to part n's move: its draft (`packets`), its
 *   issue (`issues`), the runs whose result.json (else issue.json) is for its
 *   issue (`runs`), those runs' branches and worktrees together with listed
 *   branches named `factory/<issue>-…` and worktrees named `factory-<issue>`
 *   or `factory-<issue>-…` (`branches`, `worktrees`), the PRs a
 *   `build-finished` entry in the action log (lib/log.mjs) gives for its
 *   issue (`prs`), and its issue's queued builds (`queue`). A moved run's
 *   result.json, issue.json and images/.zymase-bundle are stamped with the
 *   new ID.
 * - Part n gets a copy of part 1's session log, `<key>-<n>.jsonl`, stamped
 *   with the new ID (`sessionLogStamp`, replacing the old stamp), and of part
 *   1's images directory, `<key>-<n>.images/`, with its own `.zymase-bundle`;
 *   both are listed in the new record. A copy is not made over an existing
 *   file or directory.
 * - Every part's marker loses `part=`/`of=`; part n's names its new bundle.
 *   In every part's draft, posted or not, `#part-<m>` becomes `#<issue>` when
 *   part m is posted, else `#draft-<part m's key>`.
 * - A run, PR, branch or worktree in the original record that is for no part
 *   stays there, printing `left <item> in bundle <id>`.
 *
 * Nothing goes to GitHub: posted issues are not edited.
 *
 * `unsplitCommand` prints one line per change and ends with
 * `zymase unsplit: <n> splits made into <m> bundles` (m counts every part),
 * or `zymase unsplit: no split bundles` when there is none, so running it
 * again does nothing. A dry run (`--dry-run`) writes nothing, prints each
 * change as `would …` (`would make bundle <id> for <file>` for each later
 * part), and ends with `zymase unsplit: dry run, <n> changes; nothing
 * written`. A run that is not a dry run records `unsplit` in the action log
 * with the bundles it made (`made`) and the number of changes; a failed write
 * there only warns. The exit code is 0, or 1 outside a checkout.
 */
import { cpSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  addToBundle,
  createBundle,
  isBundleId,
  newBundleId,
  queueBuild,
  queueOf,
  readBundle,
  removeFromBundle,
  unqueueBuild,
  writeBundle,
} from "./bundle.mjs";
import { checkoutRoot } from "./factory.mjs";
import { queryLog, recordAction } from "./log.mjs";
import { imagesDirFor, isLogStamp, sessionLogStamp, withIssue } from "./packet.mjs";

const MARKER = /^<!--\s*factory-packet((?:\s+[a-z]+=[0-9a-zA-Z-]+)*)\s*-->\s*$/;

/**
 * A draft's marker as a split wrote it: its bundle ID, issue, part and
 * number of parts, or null when the text has no marker.
 * @param {string} text
 * @returns {{ bundle: string | null, issue: number | null, part: number, of: number } | null}
 */
function splitMarker(text) {
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    const found = MARKER.exec(line);
    if (!found) continue;
    /** @type {Record<string, string>} */
    const attrs = Object.fromEntries(
      [...found[1].matchAll(/\s([a-z]+)=([0-9a-zA-Z-]+)/g)].map((m) => [m[1], m[2]]),
    );
    const num = (/** @type {string | undefined} */ v) => (v && /^\d+$/.test(v) ? Number(v) : 0);
    return {
      bundle: isBundleId(attrs.bundle) ? attrs.bundle.toLowerCase() : null,
      issue: num(attrs.issue) || null,
      part: num(attrs.part) || 1,
      of: num(attrs.of) || 1,
    };
  }
  return null;
}

/**
 * `text` with its marker line taken out and a new one, naming `bundle` and
 * `issue` only, put first.
 * @param {string} text
 * @param {string} bundle
 * @param {number | null} issue
 */
function remarked(text, bundle, issue) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const at = lines.findIndex((line) => MARKER.test(line));
  if (at >= 0) lines.splice(at, 1);
  return withIssue(lines.join("\n"), issue, bundle);
}

/**
 * @typedef {{ file: string, name: string, key: string, text: string, bundle: string | null, issue: number | null, part: number, of: number }} Part
 */

/**
 * The PR numbers the action log's `build-finished` entries name, with the
 * issue each was built for (the newest entry wins).
 * @param {string} repoRoot
 * @returns {Map<number, number>}
 */
function prIssues(repoRoot) {
  /** @type {Map<number, number>} */
  const prs = new Map();
  for (const e of queryLog(repoRoot, { action: "build-finished" })) {
    const pr = String(e.details?.pr ?? "");
    const n = Number(/(?:^|\/pull\/)(\d+)$/.exec(pr)?.[1]);
    if (e.issue && Number.isInteger(n) && !prs.has(n)) prs.set(n, e.issue);
  }
  return prs;
}

/**
 * The JSON in `file`, or null when it is missing or not JSON.
 * @param {string} file
 * @returns {any}
 */
function readJson(file) {
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/**
 * Makes each part of every split its own bundle (see the top of this file).
 * Resolves with the lines to print (changes, skips and items left behind),
 * the changes counted, the splits unsplit, the bundles they became and the
 * bundles made.
 * @param {string} repoRoot
 * @param {{ dryRun?: boolean }} [opts]
 * @returns {{ lines: string[], changes: number, splits: number, bundles: number, made: string[] }}
 */
export function unsplitBundles(repoRoot, { dryRun = false } = {}) {
  const rel = (/** @type {string} */ file) => path.relative(repoRoot, file);
  const abs = (/** @type {string} */ file) => path.join(repoRoot, file);
  const packetsDir = path.join(repoRoot, ".factory", "packets");
  /** @type {string[]} */
  const lines = [];
  let changes = 0;
  /**
   * Notes a change: `<done> <what>`, or in a dry run `would <verb> <what>`.
   * @param {string} done @param {string} verb @param {string} what
   */
  const change = (done, verb, what) => {
    lines.push(`${dryRun ? `would ${verb}` : done} ${what}`);
    changes++;
  };
  /** @param {string} file @param {string} text */
  const write = (file, text) => {
    if (!dryRun) writeFileSync(file, text);
  };

  /** @type {Map<string, Part[]>} */
  const splits = new Map();
  const names = existsSync(packetsDir)
    ? readdirSync(packetsDir).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    : [];
  for (const name of names.filter((f) => f.endsWith(".md") && !f.endsWith(".body.md"))) {
    const file = path.join(packetsDir, name);
    const text = readFileSync(file, "utf8");
    const m = splitMarker(text);
    if (!m || m.of < 2) continue;
    const key = name.replace(m.part > 1 ? new RegExp(`(?:-${m.part})?\\.md$`) : /\.md$/, "");
    const part = { file, name, key: name.replace(/\.md$/, ""), text, ...m };
    splits.set(key, [...(splits.get(key) ?? []), part]);
  }

  const prs = splits.size ? prIssues(repoRoot) : new Map();
  let splitCount = 0;
  let bundleCount = 0;
  /** @type {string[]} */
  const made = [];

  for (const [key, parts] of splits) {
    parts.sort((a, b) => a.part - b.part);
    if (parts.some((p) => !p.bundle)) {
      lines.push(`skipped ${key}: run zymase backfill first`);
      continue;
    }
    const first = parts[0];
    const oldId = /** @type {string} */ (first.bundle);
    const original = readBundle(repoRoot, oldId);
    /** @type {Map<number, string>} the bundle each part ends up in, by part */
    const ids = new Map([[first.part, oldId]]);

    // The issue a listed run was for, its branch and worktree.
    const runs = (original?.runs ?? []).map((run) => {
      /** @type {{ issue: number | null, branch: string | null, worktree: string | null }} */
      const info = { issue: null, branch: null, worktree: null };
      for (const name of ["result.json", "issue.json"]) {
        const r = readJson(path.join(abs(run), name));
        if (!r) continue;
        info.issue ??= r.issue?.number ?? (Number.isInteger(r.number) ? r.number : null);
        info.branch ??= typeof r.branch === "string" ? r.branch : null;
        info.worktree ??= typeof r.worktree === "string" ? r.worktree : null;
      }
      return { run, ...info };
    });
    /** @param {number | null | undefined} issue */
    const partFor = (issue) => (issue ? parts.find((p) => p.issue === issue) : undefined);
    /** @param {string} branch @param {Part} p */
    const branchIs = (branch, p) =>
      runs.some((r) => r.branch === branch && r.issue === p.issue) ||
      (p.issue !== null && branch.startsWith(`factory/${p.issue}-`));
    /** @param {string} worktree @param {Part} p */
    const worktreeIs = (worktree, p) => {
      const at = path.resolve(repoRoot, worktree);
      const ran = runs.some(
        (r) =>
          r.worktree !== null && path.resolve(repoRoot, r.worktree) === at && r.issue === p.issue,
      );
      const named = new RegExp(`^factory-${p.issue}(-.+)?$`).test(path.basename(worktree));
      return ran || (p.issue !== null && named);
    };

    for (const p of parts.slice(1)) {
      const id = dryRun
        ? newBundleId()
        : createBundle(repoRoot, { idea: null, from: original?.idea ?? null }).id;
      ids.set(p.part, id);
      made.push(id);
      change("made", "make", `bundle ${id} for ${rel(p.file)}`);
      if (!dryRun && original?.archived) {
        const fresh = readBundle(repoRoot, id);
        if (fresh) writeBundle(repoRoot, { ...fresh, archived: original.archived });
      }
      /** @param {import("./bundle.mjs").BundleList} field @param {string | number} value */
      const move = (field, value) => {
        if (!dryRun) {
          removeFromBundle(repoRoot, oldId, field, value);
          addToBundle(repoRoot, id, field, value);
        }
        change("moved", "move", `${field} ${value} from bundle ${oldId} to ${id}`);
      };
      if (original?.packets.includes(rel(p.file))) move("packets", rel(p.file));
      else if (!dryRun) addToBundle(repoRoot, id, "packets", rel(p.file));
      if (p.issue !== null) {
        if (original?.issues.includes(p.issue)) move("issues", p.issue);
        else if (!dryRun) addToBundle(repoRoot, id, "issues", p.issue);
      }
      for (const r of runs.filter((r) => r.issue !== null && r.issue === p.issue)) {
        move("runs", r.run);
        for (const name of ["result.json", "issue.json"]) {
          const file = path.join(abs(r.run), name);
          const data = readJson(file);
          if (!data) continue;
          write(file, `${JSON.stringify({ ...data, bundle: id }, null, 2)}\n`);
          change("stamped", "stamp", `${rel(file)} with bundle ${id}`);
        }
        const stamp = path.join(abs(r.run), "images", ".zymase-bundle");
        if (existsSync(path.dirname(stamp))) {
          write(stamp, `${id}\n`);
          change("stamped", "stamp", `${rel(stamp)} with bundle ${id}`);
        }
      }
      for (const b of (original?.branches ?? []).filter((b) => branchIs(b, p))) move("branches", b);
      for (const w of (original?.worktrees ?? []).filter((w) => worktreeIs(w, p)))
        move("worktrees", w);
      for (const pr of (original?.prs ?? []).filter((n) => p.issue && prs.get(n) === p.issue))
        move("prs", pr);
      if (original && p.issue !== null) {
        for (const entry of queueOf(original).filter((e) => e.issue === p.issue)) {
          if (!dryRun) {
            queueBuild(repoRoot, id, entry);
            unqueueBuild(repoRoot, oldId, entry.issue);
          }
          change("moved", "move", `queued build of #${entry.issue} from ${oldId} to ${id}`);
        }
      }

      // The session log and images, copied from part 1's.
      const log = path.join(packetsDir, `${key}.jsonl`);
      const logCopy = path.join(packetsDir, `${p.key}.jsonl`);
      if (existsSync(log) && !existsSync(logCopy)) {
        const logLines = readFileSync(log, "utf8").split("\n");
        if (isLogStamp(logLines[0])) logLines[0] = sessionLogStamp(id);
        else logLines.unshift(sessionLogStamp(id));
        write(logCopy, logLines.join("\n"));
        if (!dryRun) addToBundle(repoRoot, id, "logs", rel(logCopy));
        change("copied", "copy", `${rel(log)} to ${rel(logCopy)}, stamped with bundle ${id}`);
      }
      const images = imagesDirFor(first.file);
      const imagesCopy = imagesDirFor(p.file);
      if (existsSync(images) && !existsSync(imagesCopy)) {
        if (!dryRun) {
          cpSync(images, imagesCopy, { recursive: true });
          writeFileSync(path.join(imagesCopy, ".zymase-bundle"), `${id}\n`);
          addToBundle(repoRoot, id, "images", rel(imagesCopy));
        }
        const what = `${rel(images)} to ${rel(imagesCopy)}, stamped with bundle ${id}`;
        change("copied", "copy", what);
      }
    }

    // Whatever is for no part stays in the original record.
    const forNoPart = [
      ...runs.filter((r) => !partFor(r.issue)).map((r) => `run ${r.run}`),
      ...(original?.branches ?? [])
        .filter((b) => !parts.some((p) => branchIs(b, p)))
        .map((b) => `branch ${b}`),
      ...(original?.worktrees ?? [])
        .filter((w) => !parts.some((p) => worktreeIs(w, p)))
        .map((w) => `worktree ${w}`),
      ...(original?.prs ?? []).filter((n) => !partFor(prs.get(n))).map((n) => `PR #${n}`),
    ];
    for (const item of forNoPart) lines.push(`left ${item} in bundle ${oldId}`);

    // Markers and references, in every part.
    for (const p of parts) {
      const id = /** @type {string} */ (ids.get(p.part));
      const refd = p.text.replace(/#part-(\d+)\b/g, (ref, m) => {
        const to = parts.find((q) => q.part === Number(m));
        if (!to) return ref;
        return to.issue ? `#${to.issue}` : `#draft-${to.key}`;
      });
      const next = remarked(refd, id, p.issue);
      if (next === p.text) continue;
      write(p.file, next);
      if (refd !== p.text) change("rewrote", "rewrite", `#part- references in ${rel(p.file)}`);
      change("marked", "mark", `${rel(p.file)} with bundle ${id} and no part`);
    }
    splitCount++;
    bundleCount += parts.length;
  }
  return { lines, changes, splits: splitCount, bundles: bundleCount, made };
}

/**
 * Runs `zymase unsplit` in the checkout the process runs in, and resolves
 * with the exit code: 0, or 1 when the directory is not a checkout.
 * @param {{ dryRun?: boolean }} opts
 * @param {{ out: (text: string) => void, err: (text: string) => void }} [io]
 * @returns {number}
 */
export function unsplitCommand(
  { dryRun = false },
  io = { out: (t) => console.log(t), err: (t) => console.error(t) },
) {
  const repoRoot = checkoutRoot(process.cwd());
  if (!repoRoot) {
    io.err(`zymase unsplit: ${process.cwd()} is not in a git checkout`);
    return 1;
  }
  const result = unsplitBundles(repoRoot, { dryRun });
  for (const line of result.lines) io.out(line);
  if (dryRun) {
    io.out(
      result.changes
        ? `zymase unsplit: dry run, ${result.changes} changes; nothing written`
        : "zymase unsplit: no split bundles",
    );
    return 0;
  }
  if (!result.splits) {
    io.out("zymase unsplit: no split bundles");
    return 0;
  }
  recordAction(repoRoot, {
    action: "unsplit",
    via: "cli",
    details: { made: result.made, changes: result.changes },
  });
  io.out(`zymase unsplit: ${result.splits} splits made into ${result.bundles} bundles`);
  return 0;
}
