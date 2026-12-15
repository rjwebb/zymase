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
 * A bundle has one packet: when a draft answers with several, each becomes
 * a draft and bundle of its own (lib/packet-command.mjs). Artifacts from
 * before bundle IDs are keyed by their draft's key instead, the file name
 * without `.md` (an issue's draft: the issue number), until `zymase backfill`
 * (lib/backfill.mjs) gives them a bundle. The web UI's Bundles screen shows
 * each bundle that is not merged or archived as one card. A GitHub issue listed as an
 * idea gets no ID until it is drafted, built or archived.
 *
 * A new record (`createBundle`) reads:
 *
 *   {
 *     "id": "<uuid>",
 *     "created": "<ISO time>",
 *     "idea": { "file": ".factory/ideas/add-a-dark-mode.md" },
 *     "packets": [], "issues": [], "logs": [], "images": [],
 *     "runs": [], "branches": [], "worktrees": [], "prs": [],
 *     "archived": null, "draft": null
 *   }
 *
 * `idea` is what the bundle grew from (`BundleIdea`), or null when it is none
 * of these (a bundle made for an idea file with no bundle line, or for a
 * draft with no issue, or a packet drafted beside another, a sibling). A
 * sibling's record may carry `from`, the idea it was drafted from, kept for
 * history only: nothing groups, orders or looks up bundles by it, and a
 * record without it has none. The lists name the bundle's packets, the issues they
 * are posted as, the drafting sessions' logs, the drafts' images
 * directories, the build runs, their branches and worktrees, and the PRs,
 * each once. Each local artifact carries the ID too: an idea file's last line
 * (`bundleLine`; whatever reads the idea leaves it out, `withoutBundleLine`),
 * a draft's marker (`bundle=`, lib/packet.mjs), its session log's first line
 * (`sessionLogStamp` in lib/packet.mjs) and its images directory's
 * `.zymase-bundle` file. `archived` and `draft` are described on `Bundle`.
 *
 * A record may also carry `queue`, the builds of its issues approved in
 * `zymase ui` and not started yet (lib/ui-queue.mjs):
 *
 *   "queue": [{ "issue": 12, "approved": "<ISO time>", "opts": { "budget": "5", ... } }]
 *
 * `opts` are the build's options, as POST /api/jobs takes them. A new record
 * has no `queue`, nor does reading add one; a record without it has an empty
 * queue (`queueOf`). `queueBuild` and `unqueueBuild` change it.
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
 *   from?: BundleIdea | null,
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
 *   queue?: QueuedBuild[],
 * }} Bundle
 * `archived` is the ISO time the bundle was archived (marked not planned, by
 * `zymase archive`), or null while it is not; a record without the field
 * reads as null. `draft` is the cost (USD) and time of the bundle's latest
 * draft and every revise since, or null when none has been recorded.
 * `queue` is the builds approved in `zymase ui` and not started yet; a
 * record without it (every record `createBundle` makes) has none.
 */

/**
 * A build approved in `zymase ui` and waiting in its bundle's queue: the
 * issue to build, when it was approved (ISO time), and the build's options.
 * @typedef {{ issue: number, approved: string, opts: Record<string, any> }} QueuedBuild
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
 * Writes `bundle` back to its record file, as it is: for a change no other
 * helper here makes (`zymase unsplit` copying `archived` and the queue onto a
 * new record).
 * @param {string} repoRoot
 * @param {Bundle} bundle
 */
export function writeBundle(repoRoot, bundle) {
  saveBundle(repoRoot, bundle);
}

/**
 * Writes a new bundle record, with every list empty, and resolves with it. The
 * ID is minted unless one is given. `from`, when given, is written too: the
 * idea a sibling was drafted from, kept for history only.
 * @param {string} repoRoot
 * @param {{ id?: string, idea?: BundleIdea | null, from?: BundleIdea | null }} [opts]
 * @returns {Bundle}
 */
export function createBundle(repoRoot, { id = newBundleId(), idea = null, from } = {}) {
  /** @type {Bundle} */
  const bundle = {
    id,
    created: new Date().toISOString(),
    idea,
    ...(from === undefined ? {} : { from }),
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
 * A bundle's queued builds: its `queue`, or none when the record has no such
 * field (or one that is not a list); entries that are not a queued build are
 * left out.
 * @param {Bundle} bundle
 * @returns {QueuedBuild[]}
 */
export function queueOf(bundle) {
  if (!Array.isArray(bundle.queue)) return [];
  return bundle.queue.filter(
    (e) =>
      e &&
      typeof e === "object" &&
      Number.isInteger(e.issue) &&
      typeof e.approved === "string" &&
      e.opts &&
      typeof e.opts === "object",
  );
}

/**
 * Puts `entry` on bundle `id`'s queue. When the issue is queued already, its
 * entry keeps its place and approval time and takes the new `opts`. Resolves
 * with the queued entry, or null when there is no such record.
 * @param {string} repoRoot
 * @param {string} id
 * @param {QueuedBuild} entry
 * @returns {QueuedBuild | null}
 */
export function queueBuild(repoRoot, id, entry) {
  const bundle = readBundle(repoRoot, id);
  if (!bundle) return null;
  const queue = queueOf(bundle);
  const had = queue.find((e) => e.issue === entry.issue);
  const queued = had
    ? { ...had, opts: { ...entry.opts } }
    : { issue: entry.issue, approved: entry.approved, opts: { ...entry.opts } };
  bundle.queue = had ? queue.map((e) => (e === had ? queued : e)) : [...queue, queued];
  saveBundle(repoRoot, bundle);
  return queued;
}

/**
 * Takes issue `issue` off bundle `id`'s queue. Resolves with whether it was
 * there; a missing record is left missing.
 * @param {string} repoRoot
 * @param {string} id
 * @param {number} issue
 * @returns {boolean}
 */
export function unqueueBuild(repoRoot, id, issue) {
  const bundle = readBundle(repoRoot, id);
  if (!bundle) return false;
  const queue = queueOf(bundle);
  if (!queue.some((e) => e.issue === issue)) return false;
  bundle.queue = queue.filter((e) => e.issue !== issue);
  saveBundle(repoRoot, bundle);
  return true;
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
