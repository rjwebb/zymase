// @ts-check
/**
 * A draft in .factory/packets/ as the server lists it, and the target revise
 * names it by, for the Work screen. Pure, so it is tested without a DOM.
 */

/**
 * A draft as GET /api/packets returns it. `blockedBy` is the issues its
 * Blocked by names, open or not, `blockedByParts` the `#part-<n>` numbers it
 * names, and `scope` the paths its Scope names.
 * @typedef {{
 *   file: string,
 *   path: string,
 *   title: string,
 *   issue: number | null,
 *   part: number,
 *   of: number,
 *   missing: string[],
 *   warnings: string[],
 *   blockedBy?: number[],
 *   blockedByParts?: number[],
 *   scope?: string[],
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
