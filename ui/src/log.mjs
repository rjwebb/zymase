// @ts-check
/**
 * The Log screen's pure helpers (Log.jsx), tested without a DOM: the query
 * its filters put on GET /api/log, and how an entry's time and details read.
 */
import { dateTime } from "./time.mjs";

/**
 * One action log entry as GET /api/log gives it (queryLog() in lib/log.mjs).
 * @typedef {object} LogEntry
 * @property {number} id
 * @property {string} time an ISO time
 * @property {string} action
 * @property {string | null} via `cli`, `ui` or `import`
 * @property {string | null} bundle
 * @property {number | null} issue
 * @property {string | null} job
 * @property {Record<string, unknown> | null} details
 * @property {string | null} source
 */

/**
 * The GET /api/log URL for the screen's filters: an action name and a bundle
 * ID, each trimmed and left out when blank.
 * @param {{ action?: string, bundle?: string }} filters
 * @returns {string}
 */
export function logUrl({ action = "", bundle = "" }) {
  const query = new URLSearchParams();
  if (action.trim()) query.set("action", action.trim());
  if (bundle.trim()) query.set("bundle", bundle.trim());
  const text = query.toString();
  return text ? `/api/log?${text}` : "/api/log";
}

/**
 * Whether an entry's time is approximate: an imported entry dated from a
 * file's times has `approximate: true` in its details.
 * @param {LogEntry} entry
 */
export const isApproximate = (entry) => entry.details?.approximate === true;

/**
 * An entry's time as the When column shows it: its local date and time, with
 * a leading `~` when it is approximate, and a tooltip (`title`) saying why, or
 * giving the exact ISO time. The ISO text as given when it cannot be read.
 * @param {LogEntry} entry
 * @returns {{ label: string, title: string }}
 */
export function timeLabel(entry) {
  const ms = Date.parse(entry.time);
  const shown = Number.isNaN(ms) ? entry.time : dateTime(ms);
  if (isApproximate(entry))
    return { label: `~${shown}`, title: `Approximate: dated from a file's times (${entry.time})` };
  return { label: shown, title: entry.time };
}

/**
 * An entry's details, compactly, as `key: value` pairs joined with ` · `:
 * a string as it is, an array's items joined with `, `, anything else as
 * JSON. `approximate` is left out, as the time shows it, and so are empty
 * values; an empty string for none.
 * @param {LogEntry} entry
 * @returns {string}
 */
export function detailText(entry) {
  return Object.entries(entry.details ?? {})
    .filter(([key, value]) => key !== "approximate" && value !== null && value !== undefined)
    .map(([key, value]) => `${key}: ${valueText(value)}`)
    .filter((pair) => !pair.endsWith(": "))
    .join(" · ");
}

/** @param {unknown} value */
function valueText(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(valueText).join(", ");
  return JSON.stringify(value);
}
