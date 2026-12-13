// @ts-check
/**
 * The action log: a dated record of every action taken in zymase, kept in a
 * local SQLite database, `.factory/log/actions.db` (`LOG_PATH`), in the main
 * checkout (the `repoRoot` each command finds with `checkoutRoot()`). It is
 * read and written with Node's built-in `node:sqlite`, so no dependency is
 * added, and can be queried with `sqlite3` or any SQLite client. Draft and
 * build sessions and the station's sandboxed checks are denied the whole
 * `.factory/log/` directory (`readDenials()` and `checkSandboxSettings()` in
 * lib/factory.mjs), and `zymase init` gitignores it.
 *
 * Schema, made on first write:
 *
 *   actions(
 *     id      INTEGER PRIMARY KEY,
 *     time    TEXT NOT NULL,   -- ISO time the action was recorded
 *     action  TEXT NOT NULL,   -- such as idea, draft-started, build-finished, archived
 *     via     TEXT,            -- cli, ui (a `zymase ui` job or route) or import
 *     bundle  TEXT,            -- the bundle ID, when known
 *     issue   INTEGER,         -- the issue number, when known
 *     job     TEXT,            -- the `zymase ui` job's ID, when it ran in one
 *     details TEXT,            -- a JSON object of the action's other fields
 *     source  TEXT UNIQUE      -- null for a live entry; an import's idempotency key
 *   )
 *
 * with indexes on `time`, `bundle` and `action`.
 *
 * `recordAction` never throws: a failed write prints one warning and the
 * command goes on. `queryLog` never creates the database.
 */
import { existsSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

/** The action log's path, relative to the main checkout. */
export const LOG_PATH = ".factory/log/actions.db";

/** How long a write waits for another writer's lock, in milliseconds. */
const BUSY_TIMEOUT_MS = 5000;

/**
 * @typedef {{
 *   action: string,
 *   via?: string | null,
 *   bundle?: string | null,
 *   issue?: number | null,
 *   job?: string | null,
 *   details?: Record<string, unknown> | null,
 * }} ActionEntry
 */

/**
 * @typedef {{
 *   id: number, time: string, action: string, via: string | null,
 *   bundle: string | null, issue: number | null, job: string | null,
 *   details: Record<string, unknown> | null, source: string | null,
 * }} LoggedAction
 */

/** @type {typeof import("node:sqlite").DatabaseSync | null} */
let DatabaseSyncClass = null;

/**
 * `node:sqlite`'s DatabaseSync, loaded on first use. Loading it may emit
 * Node's ExperimentalWarning about SQLite, which would add a line to every
 * command's stderr; that one warning is kept out, and every other warning
 * goes through as before.
 */
function databaseSync() {
  if (DatabaseSyncClass) return DatabaseSyncClass;
  const emitWarning = process.emitWarning;
  process.emitWarning = /** @type {typeof process.emitWarning} */ (
    (/** @type {any} */ warning, /** @type {any[]} */ ...rest) => {
      const first = rest[0];
      const type =
        typeof first === "string"
          ? first
          : (first?.type ?? (warning instanceof Error ? warning.name : undefined));
      const text = warning instanceof Error ? warning.message : String(warning);
      if (type === "ExperimentalWarning" && /SQLite/.test(text)) return;
      return Reflect.apply(emitWarning, process, [warning, ...rest]);
    }
  );
  try {
    const require = createRequire(import.meta.url);
    DatabaseSyncClass = require("node:sqlite").DatabaseSync;
  } finally {
    process.emitWarning = emitWarning;
  }
  return /** @type {typeof import("node:sqlite").DatabaseSync} */ (DatabaseSyncClass);
}

/** @param {import("node:sqlite").DatabaseSync} db */
function setUp(db) {
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  db.exec(`CREATE TABLE IF NOT EXISTS actions (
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
  CREATE INDEX IF NOT EXISTS actions_time ON actions (time);
  CREATE INDEX IF NOT EXISTS actions_bundle ON actions (bundle);
  CREATE INDEX IF NOT EXISTS actions_action ON actions (action);`);
}

/**
 * Records one action in the log at `repoRoot`, stamped with the time now,
 * making `.factory/log/` and the database when they are missing. Never
 * throws: a failed write (an unwritable directory, a database locked past the
 * busy timeout) prints one warning to stderr and returns.
 * @param {string} repoRoot
 * @param {ActionEntry} entry
 */
export function recordAction(repoRoot, entry) {
  /** @type {import("node:sqlite").DatabaseSync | null} */
  let db = null;
  try {
    const file = path.join(repoRoot, LOG_PATH);
    mkdirSync(path.dirname(file), { recursive: true });
    const Database = databaseSync();
    db = new Database(file, { timeout: BUSY_TIMEOUT_MS });
    setUp(db);
    db.prepare(
      "INSERT INTO actions (time, action, via, bundle, issue, job, details) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).run(
      new Date().toISOString(),
      entry.action,
      entry.via ?? null,
      entry.bundle ?? null,
      entry.issue ?? null,
      entry.job ?? null,
      entry.details ? JSON.stringify(entry.details) : null,
    );
  } catch (e) {
    console.error(
      `warning: could not record "${entry.action}" in the action log (${LOG_PATH}): ${e instanceof Error ? e.message : e}`,
    );
  } finally {
    try {
      db?.close();
    } catch {
      // Closing a database that failed to open has nothing to release.
    }
  }
}

/**
 * Where an action was taken from: `ui` when it ran in a `zymase ui` job (its
 * I/O carries the job's ID), `cli` at the terminal.
 * @param {{ job?: string } | undefined} io
 */
export function viaOf(io) {
  return io?.job ? { via: "ui", job: io.job } : { via: "cli", job: null };
}

/**
 * The log's entries at `repoRoot`, newest first, with `details` parsed,
 * filtered by bundle, issue, action, and an inclusive ISO time range, at most
 * `limit` of them. A missing database gives `[]` and is not created.
 * @param {string} repoRoot
 * @param {{ bundle?: string, issue?: number, action?: string, since?: string, until?: string, limit?: number }} [filters]
 * @returns {LoggedAction[]}
 */
export function queryLog(repoRoot, { bundle, issue, action, since, until, limit } = {}) {
  const file = path.join(repoRoot, LOG_PATH);
  if (!existsSync(file)) return [];
  const Database = databaseSync();
  const db = new Database(file, { readOnly: true, timeout: BUSY_TIMEOUT_MS });
  try {
    /** @type {string[]} */
    const where = [];
    /** @type {(string | number)[]} */
    const params = [];
    if (bundle !== undefined) where.push("bundle = ?") && params.push(bundle);
    if (issue !== undefined) where.push("issue = ?") && params.push(issue);
    if (action !== undefined) where.push("action = ?") && params.push(action);
    if (since !== undefined) where.push("time >= ?") && params.push(since);
    if (until !== undefined) where.push("time <= ?") && params.push(until);
    let sql = "SELECT * FROM actions";
    if (where.length) sql += ` WHERE ${where.join(" AND ")}`;
    sql += " ORDER BY time DESC, id DESC";
    if (limit !== undefined) {
      sql += " LIMIT ?";
      params.push(limit);
    }
    return db
      .prepare(sql)
      .all(...params)
      .map((row) => {
        const r = /** @type {any} */ (row);
        return { ...r, details: r.details ? JSON.parse(r.details) : null };
      });
  } finally {
    db.close();
  }
}
