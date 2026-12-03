// @ts-check
/**
 * Times as the UI shows them, in the browser's locale.
 */

/**
 * A time's date and time of day, or an empty string for no time.
 * @param {number | null | undefined} ms
 * @returns {string}
 */
export const dateTime = (ms) => (typeof ms === "number" ? new Date(ms).toLocaleString() : "");
