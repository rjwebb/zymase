// @ts-check
/**
 * The action log: a dated record of what was done in zymase, kept in a SQLite
 * database at `.factory/log/actions.db` (`LOG_PATH`) in the main checkout, so
 * that it can be queried with `sqlite3` or any SQLite client. It is read and
 * written with Node's built-in `node:sqlite`; no dependency is added for it.
 *
 * The commands that change state write an entry here as they go:
 * `packetCommand()` in lib/packet-command.mjs, `build()` in lib/build.mjs,
 * `archiveBundle()` in lib/archive.mjs, `backfillBundles()` in
 * lib/backfill.mjs, and the handlers of lib/ui-server.mjs for what only the
 * UI does. No session transcript or command output goes here.
 *
 * Draft, revise and build sessions and the station's sandboxed checks may not
 * read the log: `readDenials()` and `sandboxReadDenials()` in lib/factory.mjs
 * deny the whole `.factory/log/` directory. `zymase init` gitignores it.
 *
 * Schema, made on first open:
 *
 *   actions(
 *     id      INTEGER PRIMARY KEY,
 *     time    TEXT NOT NULL,   -- ISO time the action was taken
 *     action  TEXT NOT NULL,   -- such as "draft-started", "build-finished", "archived"
 *     via     TEXT,            -- "cli", "ui", or "import" for imported entries
 *     bundle  TEXT,            -- the bundle ID, when known
 *     issue   INTEGER,         -- the issue number, when known
 *     job     TEXT,            -- the `zymase ui` job's ID, when run as one
 *     details TEXT,            -- a JSON object of the action's other fields
 *     source  TEXT UNIQUE      -- null for a live entry; an import's idempotency key
 *   )
 *
 * with indexes on `time`, `bundle` and `action`.
 */
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

/** The action log's path, relative to the main checkout's root. */
export const LOG_PATH = ".factory/log/actions.db";

/** How long a write waits for another writer (a CLI command, `zymase ui`), in milliseconds. */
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

/**
 * One action to record. `time` defaults to now; `details` holds the action's
 * other fields.
 * @typedef {{
 *   action: string,
 *   time?: string,
 *   via?: "cli" | "ui" | "import" | null,
 *   bundle?: string | null,
 *   issue?: number | null,
 *   job?: string | null,
 *   details?: Record<string, unknown>,
 *   source?: string | null,
 * }} LogEntry
 */

/**
 * One recorded action, as `queryLog` returns it.
 * @typedef {{
 *   id: number, time: string, action: string, via: string | null,
 *   bundle: string | null, issue: number | null, job: string | null,
 *   details: Record<string, unknown>, source: string | null,
 * }} LoggedAction
 */

/** @type {typeof import("node:sqlite") | null} */
let sqlite = null;

/**
 * Loads `node:sqlite` on first use. A Node that still calls it experimental
 * prints an ExperimentalWarning when it loads; that one warning is dropped,
 * so a command's stderr stays as it was, and every other warning is left.
 */
function loadSqlite() {
  if (sqlite) return sqlite;
  const emitWarning = process.emitWarning;
  /** @param {any[]} args */
  const filtered = (...args) => {
    const [warning, type] = args;
    const name = typeof type === "string" ? type : (type?.type ?? warning?.name);
    if (name === "ExperimentalWarning" && /SQLite/i.test(String(warning?.message ?? warning)))
      return;
    Reflect.apply(emitWarning, process, args);
  };
  process.emitWarning = /** @type {typeof process.emitWarning} */ (filtered);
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
 * The main checkout's root for `repoRoot`: itself, or, when it is a linked
 * worktree (its `.git` a file naming `<main>/.git/worktrees/<name>`), the
 * main checkout's, so a command run from a worktree writes the main log.
 * @param {string} repoRoot
 */
export function logRoot(repoRoot) {
  const dotGit = path.join(repoRoot, ".git");
  try {
    if (!statSync(dotGit).isFile()) return repoRoot;
    const m = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dotGit, "utf8"));
    const gitdir = m ? path.resolve(repoRoot, m[1]) : "";
    const i = gitdir.lastIndexOf(`${path.sep}.git${path.sep}worktrees${path.sep}`);
    return i > 0 ? gitdir.slice(0, i) : repoRoot;
  } catch {
    return repoRoot;
  }
}

/**
 * Opens the log, making its table and indexes when they are missing.
 * @param {string} file
 */
function open(file) {
  const db = new (loadSqlite().DatabaseSync)(file, { timeout: BUSY_TIMEOUT_MS });
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};${SCHEMA}`);
  return db;
}

/**
 * Records one action in the log of the checkout at `repoRoot`, making
 * `.factory/log/` when it is missing and stamping `time` with now unless the
 * entry gives one. It never throws: a failed write (an unwritable directory,
 * a database locked for longer than the busy timeout) prints one warning on
 * stderr and the command goes on.
 * @param {string} repoRoot
 * @param {LogEntry} entry
 */
export function recordAction(repoRoot, entry) {
  /** @type {import("node:sqlite").DatabaseSync | null} */
  let db = null;
  try {
    const file = path.join(logRoot(repoRoot), LOG_PATH);
    mkdirSync(path.dirname(file), { recursive: true });
    db = open(file);
    db.prepare(
      "INSERT INTO actions (time, action, via, bundle, issue, job, details, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
      entry.time ?? new Date().toISOString(),
      entry.action,
      entry.via ?? null,
      entry.bundle ?? null,
      entry.issue ?? null,
      entry.job ?? null,
      JSON.stringify(entry.details ?? {}),
      entry.source ?? null,
    );
  } catch (e) {
    console.error(
      `zymase: could not write ${entry.action} to the action log: ${e instanceof Error ? e.message : e}`,
    );
  } finally {
    try {
      db?.close();
    } catch {
      // closing a database that failed to open leaves nothing to release
    }
  }
}

/**
 * The `via` and `job` of an action taken through `io`: `"ui"` and the job's
 * ID when a `zymase ui` job runs it, else `"cli"`.
 * @param {{ job?: string } | undefined} io
 * @returns {{ via: "ui" | "cli", job: string | null }}
 */
export function viaOf(io) {
  return io?.job ? { via: "ui", job: io.job } : { via: "cli", job: null };
}

/**
 * The actions in the log of the checkout at `repoRoot`, newest first, with
 * `details` parsed, filtered by bundle, issue, action, a time range
 * (`since` and `until`, inclusive ISO times) and at most `limit` of them.
 * A missing log gives `[]`; this does not create it.
 * @param {string} repoRoot
 * @param {{ bundle?: string, issue?: number, action?: string, since?: string, until?: string, limit?: number }} [filters]
 * @returns {LoggedAction[]}
 */
export function queryLog(repoRoot, { bundle, issue, action, since, until, limit } = {}) {
  const file = path.join(logRoot(repoRoot), LOG_PATH);
  if (!existsSync(file)) return [];
  /** @type {[string, string | number | undefined][]} */
  const filters = [
    ["bundle = ?", bundle],
    ["issue = ?", issue],
    ["action = ?", action],
    ["time >= ?", since],
    ["time <= ?", until],
  ];
  const given = filters.filter(([, value]) => value !== undefined);
  const where = given.map(([clause]) => clause);
  const params = given.map(([, value]) => /** @type {string | number} */ (value));
  let sql = "SELECT * FROM actions";
  if (where.length) sql += ` WHERE ${where.join(" AND ")}`;
  sql += " ORDER BY time DESC, id DESC";
  if (limit !== undefined) {
    sql += " LIMIT ?";
    params.push(limit);
  }
  const db = new (loadSqlite().DatabaseSync)(file, { readOnly: true, timeout: BUSY_TIMEOUT_MS });
  try {
    return db
      .prepare(sql)
      .all(...params)
      .map((row) => {
        const r = /** @type {any} */ (row);
        return { ...r, details: r.details ? JSON.parse(r.details) : {} };
      });
  } finally {
    db.close();
  }
}
