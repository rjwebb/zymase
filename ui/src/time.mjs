// @ts-check
/**
 * Times as the UI shows them, in the browser's locale.
 */

/**
 * A time (ms) as its date and time, or "" for null.
 * @param {number | null | undefined} ms
 * @returns {string}
 */
export const dateTime = (ms) => (ms == null ? "" : new Date(ms).toLocaleString());
