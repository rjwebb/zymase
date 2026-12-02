// @ts-check
/**
 * The editors with unsaved changes, so the app can warn before a reload,
 * a closed tab or a move to another screen drops them.
 */

/** @type {Set<string>} */
const dirty = new Set();

/**
 * Marks one editor as having unsaved changes, or not.
 * @param {string} id
 * @param {boolean} isDirty
 */
export function setDirty(id, isDirty) {
  if (isDirty) dirty.add(id);
  else dirty.delete(id);
}

/** Whether any editor has unsaved changes. */
export const anyDirty = () => dirty.size > 0;
