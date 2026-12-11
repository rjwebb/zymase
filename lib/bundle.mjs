// @ts-check
/**
 * Bundles: an idea with the packets, issues, build runs and PRs made from it.
 * Each bundle is a record of its own, `.factory/bundles/<id>.json`, keyed by a
 * UUID minted when zymase makes the bundle's first artifact (for a local idea,
 * `zymase idea`). The record is the index; the ID stamped on each local
 * artifact (an idea file's last line is `<!-- zymase-bundle <id> -->`) lets
 * that artifact name its bundle. Bundles are local: nothing about them is
 * written to GitHub. Archiving a bundle (lib/archive.mjs) closes its issues as
 * not planned, and still writes no bundle ID there.
 *
 * Work goes through three stages:
 * - idea: something not yet turned into a packet, either a GitHub issue (one
 *   anybody opened) or a local idea file, `.factory/ideas/<key>.md`;
 * - draft: a packet in `.factory/packets/`, made from an idea by `zymase draft`;
 * - posted: the draft written to GitHub by `zymase post`, as an issue labelled
 *   `factory`. The draft's marker then names that issue, and posting it again
 *   overwrites it.
 *
 * A bundle is an idea with everything made from it: its packets (one, or the
 * parts of a split, whether `draft` split it or a later `revise` did), the
 * issues they are posted as, their build runs and their PRs. It is keyed by
 * its bundle ID; artifacts from before bundle IDs are keyed by their draft's
 * key, part 1's file name without `.md` (for an issue's draft, the issue
 * number). The web UI's Bundles screen lists one row per bundle.
 *
 * The ID is minted when zymase makes the bundle's first artifact: for a local
 * idea that is `zymase idea` (or the Bundles screen's "+ New idea" form);
 * drafting from a GitHub issue or from a description mints it when there is
 * none yet. A GitHub issue listed as an idea gets no ID until it is drafted,
 * built or archived. The record, `.factory/bundles/<id>.json`, looks like
 *
 *     {
 *       "id": "<uuid>",
 *       "created": "<ISO time>",
 *       "idea": { "file": ".factory/ideas/add-a-dark-mode.md" },
 *       "packets": [], "issues": [], "logs": [], "images": [],
 *       "runs": [], "branches": [], "worktrees": [], "prs": [],
 *       "archived": null
 *     }
 *
 * `idea` is what the bundle grew from (`BundleIdea`). The lists name the
 * bundle's packets, the issues they are posted as, the drafting sessions'
 * logs, the issues' images, the build runs, their branches and worktrees, and
 * the PRs, each once. Each local artifact also carries the ID, so it can name
 * its bundle: an idea file's last line is `<!-- zymase-bundle <id> -->`
 * (`bundleLine`), and whatever reads the idea (its title, the description
 * `draft` works from, the web UI) leaves that line out (`withoutBundleLine`);
 * a draft's marker has `bundle=<id>`, and its session log and images directory
 * are stamped too (see `draftBundle` and the marker in lib/packet.mjs).
 *
 * Bundles are local: `.factory/bundles/` is ignored by git, and no bundle ID is
 * written to GitHub. The one thing a bundle sends there is archiving's: it
 * closes the bundle's issues as not planned.
 */
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

/**
 * What a bundle grew from: a local idea file (relative to the checkout), a
 * GitHub issue, or a description given on the command line.
 * @typedef {{ file: string } | { issue: number } | { description: string }} BundleIdea
 */

/**
 * @typedef {{
 *   id: string,
 *   created: string,
 *   idea: BundleIdea | null,
 *   packets: string[],
 *   issues: number[],
 *   logs: string[],
 *   images: string[],
 *   runs: string[],
 *   branches: string[],
 *   worktrees: string[],
 *   prs: number[],
 *   archived: string | null,
 *   draft: BundleDraft | null,
 * }} Bundle
 * `archived` is the ISO time the bundle was archived (marked not planned), or
 * null while it is not. `draft` is the time and cost of the bundle's latest
 * draft and every revise since, or null when none has been recorded.
 */

/**
 * What drafting a bundle took: `cost` in US dollars (estimated at API prices)
 * and `ms` in milliseconds, summed over the sessions' rounds.
 * @typedef {{ cost: number, ms: number }} BundleDraft
 */

/** @typedef {"packets" | "issues" | "logs" | "images" | "runs" | "branches" | "worktrees" | "prs"} BundleList */

/** The lists a bundle record holds, each added to by `addToBundle`. */
export const BUNDLE_LISTS = /** @type {const} */ ([
  "packets",
  "issues",
  "logs",
  "images",
  "runs",
  "branches",
  "worktrees",
  "prs",
]);

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LINE = /^\s*<!-- zymase-bundle (\S+) -->\s*$/;
const FENCE = /^\s*(```|~~~)/;

/** A new bundle ID: a random UUID. */
export function newBundleId() {
  return randomUUID();
}

/**
 * Whether `id` has a bundle ID's form, a UUID.
 * @param {unknown} id
 * @returns {id is string}
 */
export function isBundleId(id) {
  return typeof id === "string" && ID.test(id);
}

/**
 * The record file of bundle `id`, `.factory/bundles/<id>.json`. Throws for an
 * ID that is not a UUID, so no ID names a file outside that directory.
 * @param {string} repoRoot
 * @param {string} id
 */
export function bundleFile(repoRoot, id) {
  if (!isBundleId(id)) throw new Error(`not a bundle ID: ${id}`);
  return path.join(repoRoot, ".factory", "bundles", `${id}.json`);
}

/**
 * Writes `bundle` to its record file, through a temporary file so a reader
 * never sees half of it.
 * @param {string} repoRoot
 * @param {Bundle} bundle
 */
function saveBundle(repoRoot, bundle) {
  const file = bundleFile(repoRoot, bundle.id);
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(bundle, null, 2)}\n`);
  renameSync(tmp, file);
}

/**
 * Writes a new bundle record, with every list empty, and resolves with it. The
 * ID is minted unless one is given.
 * @param {string} repoRoot
 * @param {{ id?: string, idea?: BundleIdea | null }} [opts]
 * @returns {Bundle}
 */
export function createBundle(repoRoot, { id = newBundleId(), idea = null } = {}) {
  /** @type {Bundle} */
  const bundle = {
    id,
    created: new Date().toISOString(),
    idea,
    packets: [],
    issues: [],
    logs: [],
    images: [],
    runs: [],
    branches: [],
    worktrees: [],
    prs: [],
    archived: null,
    draft: null,
  };
  saveBundle(repoRoot, bundle);
  return bundle;
}

/**
 * Bundle `id`'s record, or null when it is missing or malformed. A list
 * missing from the file reads as empty, a missing or non-string `archived` as
 * null, and a missing or malformed `draft` as null.
 * @param {string} repoRoot
 * @param {string} id
 * @returns {Bundle | null}
 */
export function readBundle(repoRoot, id) {
  if (!isBundleId(id)) return null;
  const file = bundleFile(repoRoot, id);
  if (!existsSync(file)) return null;
  try {
    const data = JSON.parse(readFileSync(file, "utf8"));
    if (!data || typeof data !== "object" || data.id !== id) return null;
    const bundle = { ...data };
    for (const list of BUNDLE_LISTS) if (!Array.isArray(bundle[list])) bundle[list] = [];
    if (bundle.idea === undefined) bundle.idea = null;
    if (typeof bundle.archived !== "string") bundle.archived = null;
    bundle.draft = draftOf(bundle.draft);
    return /** @type {Bundle} */ (bundle);
  } catch {
    return null;
  }
}

/**
 * Every bundle record that can be read, by ID.
 * @param {string} repoRoot
 * @returns {Bundle[]}
 */
export function listBundles(repoRoot) {
  const dir = path.join(repoRoot, ".factory", "bundles");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => readBundle(repoRoot, name.replace(/\.json$/, "")))
    .filter((bundle) => bundle !== null);
}

/**
 * Adds `value` to the list `field` of bundle `id`, unless it is there
 * already, creating the record when it is missing. Resolves with the record.
 * @param {string} repoRoot
 * @param {string} id
 * @param {BundleList} field
 * @param {string | number} value
 * @returns {Bundle}
 */
export function addToBundle(repoRoot, id, field, value) {
  if (!BUNDLE_LISTS.includes(field)) throw new Error(`not a bundle list: ${field}`);
  const bundle = readBundle(repoRoot, id) ?? createBundle(repoRoot, { id });
  /** @type {(string | number)[]} */
  const list = bundle[field];
  if (!list.includes(value)) {
    list.push(value);
    saveBundle(repoRoot, bundle);
  }
  return bundle;
}

/**
 * Takes `value` out of the list `field` of bundle `id`, when the record has
 * it there. A missing record is left missing.
 * @param {string} repoRoot
 * @param {string} id
 * @param {BundleList} field
 * @param {string | number} value
 */
export function removeFromBundle(repoRoot, id, field, value) {
  if (!BUNDLE_LISTS.includes(field)) throw new Error(`not a bundle list: ${field}`);
  const bundle = readBundle(repoRoot, id);
  if (!bundle) return;
  /** @type {(string | number)[]} */
  const list = bundle[field];
  const at = list.indexOf(value);
  if (at < 0) return;
  list.splice(at, 1);
  saveBundle(repoRoot, bundle);
}

/**
 * Archives bundle `id` (marks it not planned) or unarchives it: `archived`
 * true sets the record's `archived` to the current ISO time, keeping the first
 * time when it is archived already; false sets it to null. Resolves with the
 * record, or null when there is none.
 * @param {string} repoRoot
 * @param {string} id
 * @param {boolean} archived
 * @returns {Bundle | null}
 */
export function setBundleArchived(repoRoot, id, archived) {
  const bundle = readBundle(repoRoot, id);
  if (!bundle) return null;
  const next = archived ? (bundle.archived ?? new Date().toISOString()) : null;
  if (next !== bundle.archived) {
    bundle.archived = next;
    saveBundle(repoRoot, bundle);
  }
  return bundle;
}

/**
 * `value` as a bundle's `draft`, or null when it is not one.
 * @param {unknown} value
 * @returns {BundleDraft | null}
 */
function draftOf(value) {
  if (!value || typeof value !== "object") return null;
  const { cost, ms } = /** @type {{ cost?: unknown, ms?: unknown }} */ (value);
  if (typeof cost !== "number" || typeof ms !== "number") return null;
  if (!Number.isFinite(cost) || !Number.isFinite(ms)) return null;
  return { cost, ms };
}

/**
 * Sets bundle `id`'s `draft`, the time and cost of its drafting, to `draft`.
 * Resolves with the record, or null when there is none.
 * @param {string} repoRoot
 * @param {string} id
 * @param {BundleDraft | null} draft
 * @returns {Bundle | null}
 */
export function setBundleDraft(repoRoot, id, draft) {
  const bundle = readBundle(repoRoot, id);
  if (!bundle) return null;
  bundle.draft = draft ? { cost: draft.cost, ms: draft.ms } : null;
  saveBundle(repoRoot, bundle);
  return bundle;
}

/**
 * Sets bundle `id`'s idea to `idea` when its record has none. Resolves with
 * the record, or null when there is none.
 * @param {string} repoRoot
 * @param {string} id
 * @param {BundleIdea} idea
 * @returns {Bundle | null}
 */
export function setBundleIdea(repoRoot, id, idea) {
  const bundle = readBundle(repoRoot, id);
  if (!bundle) return null;
  if (bundle.idea === null) {
    bundle.idea = idea;
    saveBundle(repoRoot, bundle);
  }
  return bundle;
}

/**
 * The ID of the bundle that grew from issue `n` or holds it among its issues,
 * or null when none does.
 * @param {string} repoRoot
 * @param {number} n
 * @returns {string | null}
 */
export function bundleForIssue(repoRoot, n) {
  const found = listBundles(repoRoot).find(
    (bundle) =>
      (bundle.idea && "issue" in bundle.idea && bundle.idea.issue === n) ||
      bundle.issues.includes(n),
  );
  return found ? found.id : null;
}

/**
 * The line that stamps a local artifact with bundle `id`.
 * @param {string} id
 */
export function bundleLine(id) {
  return `<!-- zymase-bundle ${id} -->`;
}

/**
 * Calls `each` with every line of `lines` outside code fences, with its index.
 * @param {string[]} lines
 * @param {(line: string, i: number) => void} each
 */
function outsideFences(lines, each) {
  /** @type {string | null} */
  let fence = null;
  lines.forEach((line, i) => {
    const open = line.match(FENCE);
    if (open) {
      if (fence === null) fence = open[1];
      else if (open[1] === fence) fence = null;
      return;
    }
    if (fence === null) each(line, i);
  });
}

/**
 * The bundle ID a text is stamped with, from its last `<!-- zymase-bundle <id> -->`
 * line outside code fences, or null when there is none.
 * @param {string} text
 * @returns {string | null}
 */
export function bundleOf(text) {
  /** @type {string | null} */
  let id = null;
  outsideFences(text.split("\n"), (line) => {
    const m = line.match(LINE);
    if (m && isBundleId(m[1])) id = m[1];
  });
  return id;
}

/**
 * `text` without its bundle lines outside code fences, and without the blank
 * lines they leave at its end. A text with no bundle line is given back as it is.
 * @param {string} text
 */
export function withoutBundleLine(text) {
  const lines = text.split("\n");
  /** @type {Set<number>} */
  const drop = new Set();
  outsideFences(lines, (line, i) => {
    const m = line.match(LINE);
    if (m && isBundleId(m[1])) drop.add(i);
  });
  if (!drop.size) return text;
  const kept = lines
    .filter((_, i) => !drop.has(i))
    .join("\n")
    .trimEnd();
  return kept ? `${kept}\n` : "";
}
