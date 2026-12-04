// @ts-check
/**
 * The review screen of a finished split draft: whether a bundle shows it, the
 * notes it writes, and the post it starts. Pure, so it is tested without a DOM.
 */
import { duration } from "./jobs.mjs";

/** @typedef {import("./work.mjs").Bundle} Bundle */
/** @typedef {import("./work.mjs").Part} Part */

/**
 * Whether a bundle shows the review screen: it is not archived, it has two or
 * more parts, every part has a draft, and none is posted. Once any part is
 * posted, the bundle has a row on the board and its Drafting cards are used
 * instead.
 * @param {Bundle} bundle
 */
export function reviewing(bundle) {
  if (bundle.stage === "archived" || bundle.archived) return false;
  if (bundle.parts.length < 2) return false;
  return bundle.parts.every((p) => p.file != null && p.issue == null && p.run == null);
}

/**
 * A part's size and what it touches: the number of paths in its Scope, then
 * the first two of them and "+n" for the rest, such as
 * "4 paths · lib/packet-command.mjs, bin/zymase.mjs +2".
 * @param {Part} part
 */
export function partNote(part) {
  const scope = part.scope ?? [];
  if (!scope.length) return "no paths in its Scope";
  const count = `${scope.length} path${scope.length === 1 ? "" : "s"}`;
  const rest = scope.length > 2 ? ` +${scope.length - 2}` : "";
  return `${count} · ${scope.slice(0, 2).join(", ")}${rest}`;
}

/**
 * How long the bundle's draft took and what it cost, such as "took 4m · $1.20",
 * over its latest draft and every revise since; null when its record has none.
 * @param {Bundle} bundle
 */
export function draftSummary(bundle) {
  if (!bundle.draft) return null;
  return `took ${duration(bundle.draft.ms)} · $${bundle.draft.cost.toFixed(2)}`;
}

/** "1", "1 and 2", "1, 2 and 3". @param {number[]} ns */
const listed = (ns) =>
  ns.length > 1 ? `${ns.slice(0, -1).join(", ")} and ${ns[ns.length - 1]}` : String(ns[0]);

/**
 * A warning for each ticked part blocked by a part that is not ticked and not
 * posted, such as "Part 2 is blocked by part 1, which stays a draft". They warn
 * and do not stop the post: the blocked part keeps `#part-<n>` in its issue
 * until that part is posted.
 * @param {Part[]} parts
 * @param {Set<number>} ticked the part numbers to post
 * @returns {string[]}
 */
export function blockedWarnings(parts, ticked) {
  const drafts = new Set(parts.filter((p) => p.issue == null).map((p) => p.part));
  /** @type {string[]} */
  const warnings = [];
  for (const part of parts) {
    if (!ticked.has(part.part)) continue;
    const left = (part.blockedByParts ?? []).filter((n) => !ticked.has(n) && drafts.has(n));
    if (!left.length) continue;
    warnings.push(
      left.length === 1
        ? `Part ${part.part} is blocked by part ${left[0]}, which stays a draft`
        : `Part ${part.part} is blocked by parts ${listed(left)}, which stay drafts`,
    );
  }
  return warnings;
}

/**
 * The job that posts the ticked parts: `zymase post` on part 1's draft, with
 * `parts` naming the ticked ones, or left out when every part is ticked.
 * @param {Bundle} bundle
 * @param {Set<number>} ticked
 * @returns {{ command: "post", target: string, opts: { yes: true, parts?: string } }}
 */
export function postSpec(bundle, ticked) {
  const sorted = [...bundle.parts].sort((a, b) => a.part - b.part);
  const first = sorted[0];
  const target = first?.path ?? first?.file ?? "";
  const chosen = sorted.map((p) => p.part).filter((n) => ticked.has(n));
  /** @type {{ yes: true, parts?: string }} */
  const opts = { yes: true };
  if (chosen.length !== sorted.length) opts.parts = chosen.join(",");
  return { command: "post", target, opts };
}
