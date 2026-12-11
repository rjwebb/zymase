// @ts-check
/**
 * `zymase init`: writes the files a repository needs to use the station, the
 * factory issue template (`issueTemplate()` in lib/factory.mjs) and a starter
 * station config, each only when it is missing unless forced. It needs no
 * package manager and calls no git or gh.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CONFIG_PATH, checkoutRoot, issueTemplate } from "./factory.mjs";

/** The issue template's path, relative to the repository root. */
export const TEMPLATE_PATH = ".github/ISSUE_TEMPLATE/factory.yml";

/**
 * A station config with every field at its default, for an operator to fill
 * in. What each field means, and an example, is in the comment on
 * DEFAULT_CONFIG in lib/factory.mjs.
 */
export const STARTER_CONFIG = `${JSON.stringify(
  { escalate: [], denyRead: [], checks: [], skipCommands: [], operatorSteps: null, rules: null },
  null,
  2,
)}\n`;

/**
 * Writes the issue template and the starter config into the checkout at
 * `repoRoot`, each when it is missing (or every one with `force`), making the
 * directories they go in.
 * @param {string} repoRoot
 * @param {{ force?: boolean }} [options]
 * @returns {{ wrote: string[], left: string[] }} the repository-relative paths written and left
 */
export function init(repoRoot, { force = false } = {}) {
  /** @type {{ wrote: string[], left: string[] }} */
  const result = { wrote: [], left: [] };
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
  const { wrote, left } = init(repoRoot, { force });
  for (const file of [TEMPLATE_PATH, CONFIG_PATH]) {
    if (wrote.includes(file)) console.log(`wrote ${file}`);
    if (left.includes(file)) console.log(`left ${file}: it exists; --force overwrites it`);
  }
  return 0;
}
