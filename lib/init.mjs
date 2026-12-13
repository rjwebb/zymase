// @ts-check
/**
 * `zymase init`: writes the files a repository needs to use the station, the
 * factory issue template (`issueTemplate()` in lib/factory.mjs) and a starter
 * station config, each only when it is missing unless forced, and adds the
 * station's local directories to `.gitignore`. It needs no package manager and
 * calls no git or gh. What it prints, and its --force, are in `zymase init
 * --help` (bin/zymase.mjs).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CONFIG_PATH, checkoutRoot, issueTemplate } from "./factory.mjs";

/** The issue template's path, relative to the repository root. */
export const TEMPLATE_PATH = ".github/ISSUE_TEMPLATE/factory.yml";

/** A station config with every field at its default, for an operator to fill in. */
export const STARTER_CONFIG = `${JSON.stringify(
  { escalate: [], denyRead: [], checks: [], skipCommands: [], operatorSteps: null, rules: null },
  null,
  2,
)}\n`;

/**
 * The directories of local files zymase keeps in a checkout, which are not
 * meant to be committed: drafts, ideas, run records, bundle records and the
 * action log (lib/log.mjs).
 */
export const LOCAL_DIRS = [
  ".factory/packets/",
  ".factory/ideas/",
  ".factory/runs/",
  ".factory/bundles/",
  ".factory/log/",
];

/**
 * Appends to the `.gitignore` at the root of `repoRoot` (making it if needed)
 * each of `LOCAL_DIRS` it does not already ignore, as the line itself, without
 * its trailing `/`, with a leading `/`, or by ignoring all of `.factory/`.
 * The entries go under a `# zymase's local files` line. --force does not
 * change this: an entry already there is never added again.
 * @param {string} repoRoot
 * @returns {string[]} the entries added
 */
export function ignoreLocalDirs(repoRoot) {
  const file = path.join(repoRoot, ".gitignore");
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  const lines = new Set(
    text
      .split("\n")
      .map((l) => l.trim().replace(/^\//, "").replace(/\/$/, ""))
      .filter(Boolean),
  );
  const missing = LOCAL_DIRS.filter(
    (dir) => !lines.has(dir.replace(/\/$/, "")) && !lines.has(".factory"),
  );
  if (missing.length) {
    const start = text && !text.endsWith("\n") ? "\n" : "";
    writeFileSync(file, `${text}${start}# zymase's local files\n${missing.join("\n")}\n`);
  }
  return missing;
}

/**
 * Writes the issue template and the starter config into the checkout at
 * `repoRoot`, each when it is missing (or every one with `force`), making the
 * directories they go in, and adds `LOCAL_DIRS` to its `.gitignore`.
 * @param {string} repoRoot
 * @param {{ force?: boolean }} [options]
 * @returns {{ wrote: string[], left: string[], ignored: string[] }} the repository-relative paths written and left, and the `.gitignore` entries added
 */
export function init(repoRoot, { force = false } = {}) {
  /** @type {{ wrote: string[], left: string[], ignored: string[] }} */
  const result = { wrote: [], left: [], ignored: [] };
  for (const [file, text] of [
    [TEMPLATE_PATH, issueTemplate()],
    [CONFIG_PATH, STARTER_CONFIG],
  ]) {
    const target = path.join(repoRoot, file);
    if (!force && existsSync(target)) {
      result.left.push(file);
      continue;
    }
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, text);
    result.wrote.push(file);
  }
  result.ignored = ignoreLocalDirs(repoRoot);
  return result;
}

/**
 * Runs `zymase init` in the checkout holding the working directory, printing
 * one line per file, and returns the exit code: 1 outside a checkout, else 0.
 * @param {{ force?: boolean }} options
 * @returns {number}
 */
export function initCommand({ force = false }) {
  const repoRoot = checkoutRoot(process.cwd());
  if (!repoRoot) {
    console.error("zymase init: not in a git checkout; run it from the repository to set up");
    return 1;
  }
  const { wrote, left, ignored } = init(repoRoot, { force });
  for (const file of [TEMPLATE_PATH, CONFIG_PATH]) {
    if (wrote.includes(file)) console.log(`wrote ${file}`);
    if (left.includes(file)) console.log(`left ${file}: it exists; --force overwrites it`);
  }
  if (ignored.length) console.log(`added ${ignored.join(", ")} to .gitignore`);
  else console.log("left .gitignore: it ignores zymase's local files");
  return 0;
}
