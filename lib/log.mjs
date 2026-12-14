// @ts-check
/**
 * The action log: a dated record of what was done with zymase, kept in a
 * SQLite database in the main checkout, `.factory/log/actions.db`
 * (`LOG_PATH`). It is read and written with Node's built-in `node:sqlite`,
 * and can be queried with `sqlite3` or any SQLite client.
 *
 * Commands record their actions with `recordAction()`; `queryLog()` reads them
 * back. Draft and build sessions, and the station's sandboxed checks, may not
 * read `.factory/log/` (`readDenials()` and `checkSandboxSettings()` in
 * lib/factory.mjs), and `zymase init` gitignores it.
 *
 * The schema, made when the database is first opened:
 *
 *     actions(id INTEGER PRIMARY KEY, time TEXT NOT NULL, action TEXT NOT NULL,
 *             via TEXT, bundle TEXT, issue INTEGER, job TEXT, details TEXT,
 *             source TEXT UNIQUE)
 *
 * with indexes on `time`, `bundle` and `action`.
 * - `time`: when the action happened, an ISO time.
 * - `action`: what it was, such as `idea`, `draft-started`, `post`,
 *   `build-finished` or `archived`.
 * - `via`: `cli` for a command at the terminal, `ui` for one `zymase ui` ran
 *   (the I/O object's `job` is set), `import` for an entry imported from
 *   earlier work.
 * - `bundle`, `issue`, `job`: the bundle ID, issue number and `zymase ui` job
 *   ID the action concerns, each null when there is none.
 * - `details`: a JSON object of the action's other fields, such as an exit
 *   code or the issues it posted.
 * - `source`: null for an entry recorded as it happened; an imported entry's
 *   key, which keeps each import from adding it twice.
 */
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

/** The action log, relative to the main checkout's root. */
export const LOG_PATH = ".factory/log/actions.db";

/** How long a write waits for another process's lock, in milliseconds. */
const BUSY_TIMEOUT_MS = 5000;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS actions (
  id INTEGER PRIMARY KEY,
  time TEXT NOT NULL,
  action TEXT NOT NULL,
  via TEXT,
  bundle TEXT,
  issue INTEGER,
  job TEXT,
  details TEXT,
  source TEXT UNIQUE
);
CREATE INDEX IF NOT EXISTS actions_time ON actions(time);
CREATE INDEX IF NOT EXISTS actions_bundle ON actions(bundle);
CREATE INDEX IF NOT EXISTS actions_action ON actions(action);
`;

/** @type {typeof import("node:sqlite") | null} */
let sqlite = null;

/**
 * `node:sqlite`, loaded the first time the log is opened. A Node that still
 * calls it experimental prints an `ExperimentalWarning` when it loads; that
 * one warning, which names SQLite, is dropped so it does not reach a
 * command's stderr, and every other warning goes on as before.
 */
function loadSqlite() {
  if (sqlite) return sqlite;
  const emitWarning = process.emitWarning;
  process.emitWarning = /** @type {typeof process.emitWarning} */ (
    (/** @type {any} */ warning, /** @type {any[]} */ ...rest) => {
      const type = typeof rest[0] === "string" ? rest[0] : rest[0]?.type;
      const name = warning instanceof Error ? warning.name : type;
      if (name === "ExperimentalWarning" && /SQLite/.test(String(warning?.message ?? warning)))
        return;
      return /** @type {any} */ (emitWarning).call(process, warning, ...rest);
    }
  );
  try {
    sqlite = /** @type {typeof import("node:sqlite")} */ (
      createRequire(import.meta.url)("node:sqlite")
    );
  } finally {
    process.emitWarning = emitWarning;
  }
  return sqlite;
}

/**
 * The log's database, opened with its schema and busy timeout.
 * @param {string} file
 */
function open(file) {
  const db = new (loadSqlite().DatabaseSync)(file, { timeout: BUSY_TIMEOUT_MS });
  db.exec(SCHEMA);
  return db;
}

/**
 * @typedef {object} ActionEntry
 * @property {string} action
 * @property {string} [time] when it happened; now when not given
 * @property {"cli" | "ui" | "import" | null} [via]
 * @property {string | null} [bundle]
 * @property {number | null} [issue]
 * @property {string | null} [job]
 * @property {Record<string, unknown>} [details]
 */

/**
 * Records one action in the log of the checkout at `repoRoot`, making
 * `.factory/log/` and the database when they are missing, and stamping the
 * time. It never throws: a failed write (an unwritable directory, a database
 * locked past the busy timeout) prints one warning and the command goes on.
 * @param {string} repoRoot
 * @param {ActionEntry} entry
 */
export function recordAction(repoRoot, entry) {
  const file = path.join(repoRoot, LOG_PATH);
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    const db = open(file);
    try {
      db.prepare(
        "INSERT INTO actions (time, action, via, bundle, issue, job, details) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ).run(
        entry.time ?? new Date().toISOString(),
        entry.action,
        entry.via ?? null,
        entry.bundle ?? null,
        entry.issue ?? null,
        entry.job ?? null,
        entry.details && Object.keys(entry.details).length ? JSON.stringify(entry.details) : null,
      );
    } finally {
      db.close();
    }
  } catch (e) {
    console.warn(
      `zymase: could not write to the action log (${LOG_PATH}): ${/** @type {Error} */ (e).message}`,
    );
  }
}

/**
 * Where an action was taken: `ui` when a `zymase ui` job ran it (the I/O
 * object has a `job`), `cli` otherwise; and that job's ID.
 * @param {{ job?: string } | undefined} io
 * @returns {{ via: "cli" | "ui", job: string | null }}
 */
export function actionVia(io) {
  return io?.job ? { via: "ui", job: io.job } : { via: "cli", job: null };
}

/**
 * @typedef {object} LogEntry
 * @property {number} id
 * @property {string} time
 * @property {string} action
 * @property {string | null} via
 * @property {string | null} bundle
 * @property {number | null} issue
 * @property {string | null} job
 * @property {Record<string, unknown> | null} details
 * @property {string | null} source
 */

/**
 * The log's entries, newest first, with `details` parsed: those for one
 * `bundle`, `issue` or `action` when given, from `since` (inclusive) to
 * `until` (exclusive), ISO times, and at most `limit` of them. No entries
 * when the checkout has no log; it does not create one.
 * @param {string} repoRoot
 * @param {{ bundle?: string, issue?: number, action?: string, since?: string, until?: string, limit?: number }} [filter]
 * @returns {LogEntry[]}
 */
export function queryLog(repoRoot, { bundle, issue, action, since, until, limit } = {}) {
  const file = path.join(repoRoot, LOG_PATH);
  let db;
  try {
    db = new (loadSqlite().DatabaseSync)(file, { readOnly: true, timeout: BUSY_TIMEOUT_MS });
  } catch {
    return [];
  }
  try {
    /** @type {string[]} */
    const where = [];
    /** @type {(string | number)[]} */
    const params = [];
    if (bundle !== undefined) where.push("bundle = ?") && params.push(bundle);
    if (issue !== undefined) where.push("issue = ?") && params.push(issue);
    if (action !== undefined) where.push("action = ?") && params.push(action);
    if (since !== undefined) where.push("time >= ?") && params.push(since);
    if (until !== undefined) where.push("time < ?") && params.push(until);
    let sql = "SELECT * FROM actions";
    if (where.length) sql += ` WHERE ${where.join(" AND ")}`;
    sql += " ORDER BY time DESC, id DESC";
    if (limit !== undefined) sql += ` LIMIT ${Math.max(0, Math.floor(limit))}`;
    return db
      .prepare(sql)
      .all(...params)
      .map((row) => ({
        .../** @type {any} */ (row),
        details: row.details ? JSON.parse(String(row.details)) : null,
      }));
  } catch {
    return [];
  } finally {
    db.close();
  }
}
