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

/**
 * When a GitHub issue or PR was opened and last updated (ISO 8601 times), as
 * `created <date time> · updated <date time>`, leaving out each time that is
 * not known or cannot be read; an empty string when neither is.
 * @param {string | null | undefined} createdAt
 * @param {string | null | undefined} updatedAt
 * @returns {string}
 */
export function createdUpdated(createdAt, updatedAt) {
  /** @param {string | null | undefined} iso */
  const ms = (iso) => {
    const t = iso ? Date.parse(iso) : Number.NaN;
    return Number.isNaN(t) ? null : t;
  };
  const created = ms(createdAt);
  const updated = ms(updatedAt);
  return [
    created !== null && `created ${dateTime(created)}`,
    updated !== null && `updated ${dateTime(updated)}`,
  ]
    .filter(Boolean)
    .join(" · ");
}
