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
 *
 * Work done before the log is imported into it by `importPast()`: exactly
 * from the times zymase recorded (bundle records and run directory names),
 * and approximately, with `approximate: true` in the details, from file times
 * (ideas, drafts, drafting session logs and each run's result.json). It runs
 * once when `recordAction` makes the database, so the first command after
 * upgrading imports past work, and again from `zymase backfill`.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { bundleOf, isBundleId, queueOf, readBundle } from "./bundle.mjs";
import { isLogStamp, readDraft } from "./packet.mjs";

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
 * time. When it makes the database, it first imports past work into it
 * (`importPast`). It never throws: a failed import or write (an unwritable
 * directory, a database locked past the busy timeout) prints one warning and
 * the command goes on.
 * @param {string} repoRoot
 * @param {ActionEntry} entry
 */
export function recordAction(repoRoot, entry) {
  const file = path.join(repoRoot, LOG_PATH);
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    const fresh = !existsSync(file);
    const db = open(file);
    try {
      if (fresh) {
        try {
          insertImported(db, pastEntries(repoRoot));
        } catch (e) {
          console.warn(
            `zymase: could not import past work into the action log (${LOG_PATH}): ${/** @type {Error} */ (e).message}`,
          );
        }
      }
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

/**
 * @typedef {object} ImportEntry
 * @property {string} source
 * @property {string} time
 * @property {string} action
 * @property {string | null} bundle
 * @property {number | null} issue
 * @property {Record<string, unknown>} details
 */

/**
 * A run directory's name, `<n>-<ISO time with : and . as ->` (lib/build.mjs),
 * read back: its issue and the time it started, or null for any other name.
 * @param {string} name
 */
function parseRunDir(name) {
  const m = /^(\d+)-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/.exec(name);
  if (!m) return null;
  const time = Date.parse(`${m[2]}T${m[3]}:${m[4]}:${m[5]}.${m[6]}Z`);
  if (Number.isNaN(time)) return null;
  return { issue: Number(m[1]), time: new Date(time).toISOString() };
}

/**
 * A file's times, as ISO times: `created`, its creation time (`birthtime`,
 * or its modified time where the platform gives none), never later than
 * `modified`, its modified time.
 * @param {string} file
 */
function fileTimes(file) {
  const st = statSync(file);
  const born = st.birthtimeMs > 0 ? Math.min(st.birthtimeMs, st.mtimeMs) : st.mtimeMs;
  return { created: new Date(born).toISOString(), modified: st.mtime.toISOString() };
}

/**
 * An ISO time, or null for anything else.
 * @param {unknown} t
 */
const isoTime = (t) => (typeof t === "string" && !Number.isNaN(Date.parse(t)) ? t : null);

/**
 * The entries earlier work left on disk, for `importPast` (see there).
 * Anything that cannot be read or parsed is skipped with one warning.
 * @param {string} repoRoot
 * @returns {ImportEntry[]}
 */
function pastEntries(repoRoot) {
  const factory = path.join(repoRoot, ".factory");
  const rel = (/** @type {string} */ file) => path.relative(repoRoot, file);
  const list = (/** @type {string} */ dir) => (existsSync(dir) ? readdirSync(dir).sort() : []);
  /** @param {string} file @param {unknown} e */
  const skip = (file, e) =>
    console.warn(
      `zymase: skipped ${rel(file)} importing past work into the action log: ${e instanceof Error ? e.message : String(e)}`,
    );
  /** @type {ImportEntry[]} */
  const entries = [];

  // Bundle records: their created, archived and queue approval times.
  const bundlesDir = path.join(factory, "bundles");
  for (const name of list(bundlesDir).filter((f) => f.endsWith(".json"))) {
    const file = path.join(bundlesDir, name);
    const id = name.replace(/\.json$/, "");
    const bundle = readBundle(repoRoot, id);
    const created = isoTime(bundle?.created);
    if (!bundle || !created) {
      skip(file, "not a bundle record with a created time");
      continue;
    }
    entries.push({
      source: `bundle:${id}:created`,
      time: created,
      action: "bundle-created",
      bundle: id,
      issue: null,
      details: { idea: bundle.idea },
    });
    const archived = isoTime(bundle.archived);
    if (archived)
      entries.push({
        source: `bundle:${id}:archived`,
        time: archived,
        action: "archived",
        bundle: id,
        issue: null,
        details: {},
      });
    for (const q of queueOf(bundle)) {
      const approved = isoTime(q.approved);
      if (!approved || !Number.isInteger(q.issue)) continue;
      entries.push({
        source: `bundle:${id}:queue:${q.issue}:${q.approved}`,
        time: approved,
        action: "build-approved",
        bundle: id,
        issue: q.issue,
        details: {},
      });
    }
  }

  // Build runs: started at the time in the directory's name; finished about
  // when result.json was written.
  const runsDir = path.join(factory, "runs");
  for (const dir of list(runsDir)) {
    const run = parseRunDir(dir);
    if (!run) continue;
    const runPath = rel(path.join(runsDir, dir));
    const resultFile = path.join(runsDir, dir, "result.json");
    /** @type {{ state?: unknown, bundle?: unknown } | null} */
    let result = null;
    /** @type {string | null} */
    let finished = null;
    if (existsSync(resultFile)) {
      try {
        const parsed = JSON.parse(readFileSync(resultFile, "utf8"));
        if (!parsed || typeof parsed !== "object") throw new Error("not a JSON object");
        finished = fileTimes(resultFile).modified;
        result = parsed;
      } catch (e) {
        skip(resultFile, e);
      }
    }
    const bundle = typeof result?.bundle === "string" ? result.bundle : null;
    entries.push({
      source: `run:${dir}:started`,
      time: run.time,
      action: "build-started",
      bundle,
      issue: run.issue,
      details: { run: runPath },
    });
    if (result && finished)
      entries.push({
        source: `run:${dir}:finished`,
        time: finished,
        action: "build-finished",
        bundle,
        issue: run.issue,
        details: {
          run: runPath,
          state: typeof result.state === "string" ? result.state : null,
          approximate: true,
          file: rel(resultFile),
        },
      });
  }

  // Ideas: written about when the file was made; last changed when it was modified.
  const ideasDir = path.join(factory, "ideas");
  for (const name of list(ideasDir).filter((f) => f.endsWith(".md"))) {
    const file = path.join(ideasDir, name);
    try {
      const bundle = bundleOf(readFileSync(file, "utf8"));
      const { created, modified } = fileTimes(file);
      const details = { approximate: true, file: rel(file) };
      entries.push({
        source: `idea:${rel(file)}:created`,
        time: created,
        action: "idea",
        bundle,
        issue: null,
        details,
      });
      if (modified > created)
        entries.push({
          source: `idea:${rel(file)}:modified:${modified}`,
          time: modified,
          action: "idea-edited",
          bundle,
          issue: null,
          details: { ...details, note: "last changed" },
        });
    } catch (e) {
      skip(file, e);
    }
  }

  // Drafts (each part's .md, not a .body.md) and their drafting session logs.
  const packetsDir = path.join(factory, "packets");
  for (const name of list(packetsDir)) {
    const file = path.join(packetsDir, name);
    try {
      if (name.endsWith(".md") && !name.endsWith(".body.md")) {
        const draft = readDraft(readFileSync(file, "utf8"));
        const { created, modified } = fileTimes(file);
        const details = { approximate: true, file: rel(file), part: draft.part };
        entries.push({
          source: `draft:${rel(file)}:created`,
          time: created,
          action: "draft-finished",
          bundle: draft.bundle,
          issue: draft.issue,
          details,
        });
        if (modified > created)
          entries.push({
            source: `draft:${rel(file)}:modified:${modified}`,
            time: modified,
            action: "draft-edited",
            bundle: draft.bundle,
            issue: draft.issue,
            details: { ...details, note: "last changed" },
          });
      } else if (name.endsWith(".jsonl")) {
        const stamp = readFileSync(file, "utf8")
          .split("\n")
          .find((line) => isLogStamp(line));
        const id = stamp ? JSON.parse(stamp).bundle : null;
        const { modified } = fileTimes(file);
        entries.push({
          source: `session-log:${rel(file)}:${modified}`,
          time: modified,
          action: "drafting-session",
          bundle: isBundleId(id) ? id.toLowerCase() : null,
          issue: null,
          details: { approximate: true, file: rel(file), note: "last ran" },
        });
      }
    } catch (e) {
      skip(file, e);
    }
  }
  return entries;
}

/**
 * Inserts `entries` into `db` with `via: "import"`, each once by its
 * `source`, in one transaction. Resolves with the number added.
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {ImportEntry[]} entries
 * @returns {number}
 */
function insertImported(db, entries) {
  const insert = db.prepare(
    "INSERT OR IGNORE INTO actions (time, action, via, bundle, issue, job, details, source) VALUES (?, ?, 'import', ?, ?, NULL, ?, ?)",
  );
  let added = 0;
  db.exec("BEGIN");
  try {
    for (const e of entries)
      added += Number(
        insert.run(
          e.time,
          e.action,
          e.bundle,
          e.issue,
          Object.keys(e.details).length ? JSON.stringify(e.details) : null,
          e.source,
        ).changes,
      );
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
  return added;
}

/**
 * Imports the work done before the log into the log of the checkout at
 * `repoRoot`, and resolves with the number of entries added; with `dryRun`,
 * the number it would add, writing nothing and making no database. Each
 * entry has `via: "import"` and a `source` key, and is inserted with
 * `INSERT OR IGNORE`, so an import run again adds only what is new.
 * `zymase backfill` runs it, and so does `recordAction` when it makes the
 * database.
 *
 * From the times zymase recorded (exact):
 * - `bundle-created` at each bundle record's `created`, its details the
 *   bundle's `idea` (`bundle:<id>:created`); `archived` at its `archived`,
 *   when set (`bundle:<id>:archived`); `build-approved` at each `queue`
 *   entry's `approved` (`bundle:<id>:queue:<issue>:<approved>`).
 * - `build-started` for each `.factory/runs/<n>-<time>` directory at the
 *   time in its name, with issue n and the bundle its result.json names, if
 *   any (`run:<dir>:started`).
 *
 * From file times (approximate: the details carry `approximate: true` and
 * the `file` dated from):
 * - `build-finished` at a run's result.json's modified time, with its `state`
 *   (`run:<dir>:finished`); the record holds no end time.
 * - `idea` at each `.factory/ideas/*.md`'s creation time (`birthtime`, or its
 *   modified time where the platform gives none; never later than its
 *   modified time), with the bundle of its bundle line
 *   (`idea:<file>:created`); `idea-edited` at its modified time when that is
 *   later (`idea:<file>:modified:<mtime>`).
 * - `draft-finished` at each draft's (`.factory/packets/*.md`, not a
 *   `.body.md`) creation time, with the bundle, issue and part of its marker
 *   (`draft:<file>:created`); `draft-edited` at its modified time when that
 *   is later, noted "last changed", since a revise and an edit by hand look
 *   alike (`draft:<file>:modified:<mtime>`).
 * - `drafting-session` at each session log's (`<key>.jsonl`) modified time,
 *   the last time a draft, question round or revise ran, with the bundle of
 *   its stamp line (`session-log:<file>:<mtime>`).
 *
 * A modified-time entry is keyed by that time, so an import after a later
 * change adds a new entry and keeps the earlier one. A record, result.json,
 * idea, draft or log that cannot be read or parsed is skipped with one
 * warning naming it. Nothing it reads is changed. It throws when the
 * database cannot be opened or written.
 * @param {string} repoRoot
 * @param {{ dryRun?: boolean }} [opts]
 * @returns {number}
 */
export function importPast(repoRoot, { dryRun = false } = {}) {
  const entries = pastEntries(repoRoot);
  const file = path.join(repoRoot, LOG_PATH);
  if (dryRun) {
    if (!existsSync(file)) return entries.length;
    const db = new (loadSqlite().DatabaseSync)(file, { readOnly: true, timeout: BUSY_TIMEOUT_MS });
    try {
      const has = db.prepare("SELECT 1 FROM actions WHERE source = ?");
      return entries.filter((e) => !has.get(e.source)).length;
    } finally {
      db.close();
    }
  }
  mkdirSync(path.dirname(file), { recursive: true });
  const db = open(file);
  try {
    return insertImported(db, entries);
  } finally {
    db.close();
  }
}
