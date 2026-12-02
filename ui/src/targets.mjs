// @ts-check
/**
 * The drafts in .factory/packets/ that a subcommand can take as its target,
 * for the New job screen. Pure, so it is tested without a DOM.
 */

/**
 * A draft as GET /api/packets returns it.
 * @typedef {{
 *   file: string,
 *   path: string,
 *   title: string,
 *   issue: number | null,
 *   part: number,
 *   of: number,
 *   missing: string[],
 *   warnings: string[],
 * }} Packet
 */

/**
 * What revise names a draft file by: its first part's issue number (123.md, 123-2.md) or
 * key (some-idea.md, some-idea-2.md), since part 1 carries the session log.
 * @param {string} file
 * @param {number} [part]
 */
export const reviseTarget = (file, part = 1) =>
  file.replace(part > 1 ? new RegExp(`(?:-${part})?\\.md$`) : /\.md$/, "");

/**
 * A draft's line in a list: its file, title, issue or "not posted", and part of a split.
 * @param {Packet} p
 */
const label = (p) =>
  [p.file, p.title, p.issue ? `#${p.issue}` : "not posted", p.of > 1 ? `${p.part} of ${p.of}` : ""]
    .filter(Boolean)
    .join(" · ");

/**
 * The packets that can be `command`'s target, each as the target to send and a label:
 * check and post take every packet by its path; revise every draft once, by issue number
 * or key (a split's later parts have no entry); build the posted ones, once per issue;
 * draft none.
 * @param {string} command
 * @param {Packet[]} packets
 * @returns {{ target: string, label: string }[]}
 */
export function packetTargets(command, packets) {
  /** @type {{ target: string, label: string }[]} */
  const out = [];
  const seen = new Set();
  /** @param {string} target @param {Packet} p */
  const add = (target, p) => {
    if (seen.has(target)) return;
    seen.add(target);
    out.push({ target, label: label(p) });
  };
  for (const p of packets) {
    if (command === "check" || command === "post") add(p.path, p);
    else if (command === "revise" && !(p.part > 1)) add(reviseTarget(p.file, p.part), p);
    else if (command === "build" && p.issue) add(String(p.issue), p);
  }
  return out;
}
