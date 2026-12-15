// @ts-check
/**
 * A draft in .factory/packets/ as the server lists it, and the target revise
 * names it by, for the Work screen. Pure, so it is tested without a DOM.
 */

/**
 * A draft as GET /api/packets returns it. `blockedBy` is the issues its
 * Blocked by names, open or not, `blockedByDrafts` the keys of the drafts it
 * names as `#draft-<key>`, and `scope` the paths its Scope names.
 * @typedef {{
 *   file: string,
 *   path: string,
 *   title: string,
 *   issue: number | null,
 *   missing: string[],
 *   warnings: string[],
 *   blockedBy?: number[],
 *   blockedByDrafts?: string[],
 *   scope?: string[],
 * }} Packet
 */

/**
 * What revise names a draft file by: its key, the file name without `.md`
 * (123.md gives 123, 123-2.md gives 123-2, some-idea-2.md gives some-idea-2),
 * as each draft is its own bundle.
 * @param {string} file
 */
export const reviseTarget = (file) => file.replace(/\.md$/, "");
