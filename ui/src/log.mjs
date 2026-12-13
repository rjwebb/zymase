// @ts-check
/**
 * The Log screen's pure helpers (Log.jsx): the GET /api/log address for its
 * filters, and how an entry's time and details read. Pure, so they are
 * tested without a DOM.
 */
import { dateTime } from "./time.mjs";

/**
 * An action log entry as GET /api/log gives it (queryLog() in lib/log.mjs).
 * @typedef {{
 *   id: number, time: string, action: string, via: string | null,
 *   bundle: string | null, issue: number | null, job: string | null,
 *   details: Record<string, unknown> | null, source: string | null,
 * }} LogEntry
 */

/**
 * The GET /api/log address for the Log screen's filters: `action` and
 * `bundle`, each trimmed and left out when empty.
 * @param {{ action?: string, bundle?: string }} filters
 * @returns {string}
 */
export function logUrl({ action = "", bundle = "" } = {}) {
  const query = new URLSearchParams();
  if (action.trim()) query.set("action", action.trim());
  if (bundle.trim()) query.set("bundle", bundle.trim());
  const text = query.toString();
  return text ? `/api/log?${text}` : "/api/log";
}

/**
 * An entry's time as the Log shows it: its local date and time, with a
 * leading `~` and a tooltip when its details say `approximate: true` (an
 * import dated from a file's times); an unreadable time shows as given.
 * @param {Pick<LogEntry, "time" | "details">} entry
 * @returns {{ text: string, title: string }}
 */
export function timeLabel(entry) {
  const ms = Date.parse(entry.time);
  const shown = Number.isNaN(ms) ? entry.time : dateTime(ms);
  if (entry.details?.approximate === true)
    return { text: `~${shown}`, title: "Approximate: dated from a file's times when imported" };
  return { text: shown, title: entry.time };
}

/**
 * An entry's other details, compactly: `key: value` pairs joined by ` · `,
 * in their order, a value that is not a string or number as JSON, and
 * `approximate` left out (the time shows it). Empty when there are none.
 * @param {Pick<LogEntry, "details">} entry
 * @returns {string}
 */
export function detailText(entry) {
  return Object.entries(entry.details ?? {})
    .filter(([key]) => key !== "approximate")
    .map(([key, value]) => {
      const shown =
        typeof value === "string" || typeof value === "number"
          ? String(value)
          : JSON.stringify(value);
      return `${key}: ${shown}`;
    })
    .join(" · ");
}
