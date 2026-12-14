// @ts-check
/**
 * The action log: a dated record of what was done with zymase, kept in a
 * SQLite database in the main checkout, `.factory/log/actions.db`
 * (`LOG_PATH`). It is read and written with Node's built-in `node:sqlite`,
 * and can be queried with `sqlite3` or any SQLite client.
 *
 * Commands record their actions with `recordAction()`; `zymase ui` records
 * the merges of factory/ PRs it learns of from GitHub with `recordMerges()`;
 * `queryLog()` reads them back. Draft and build sessions, and the station's sandboxed checks, may not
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
 *   earlier work, `github` for an event zymase learned of from GitHub (a
 *   factory/ PR's merge, `recordMerges`).
 * - `bundle`, `issue`, `job`: the bundle ID, issue number and `zymase ui` job
 *   ID the action concerns, each null when there is none.
 * - `details`: a JSON object of the action's other fields, such as an exit
 *   code or the issues it posted.
 * - `source`: null for an entry recorded as it happened; an imported entry's
 *   key, which keeps each import from adding it twice; or a GitHub event's
 *   key (`pr:<n>:merged`), which keeps it from being added twice when
 *   zymase learns of it again.
 *
 * Work done before the log is imported from it (`importPast`, `pastEntries`):
 * from the times zymase recorded (bundle records' `created`, `archived` and
 * queue `approved` times, and run directories' names), and, marked
 * `approximate: true` in their details, from file times (ideas, drafts,
 * drafting session logs and runs' result.json). Each imported entry has
 * `via: "import"`. The import runs once when the database is created (`open`),
 * taking the entries dated before the process started, and again, in full,
 * on each `zymase backfill` (lib/backfill.mjs).
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { bundleOf, listBundles } from "./bundle.mjs";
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
 * The log's database, opened with its schema and busy timeout. When `open`
 * creates the database (the file did not exist before), it imports the past
 * work of the checkout at `repoRoot` into it once (`pastEntries`), so the
 * first command after upgrading fills the log without the operator running
 * anything. That import takes only the entries dated before this process
 * started, so the action the command is about to record, whose files it has
 * just written, is not imported as well; `zymase backfill` imports the rest.
 * A failed import prints one warning and the command goes on, as
 * `recordAction` does.
 * @param {string} file
 * @param {string} repoRoot
 */
function open(file, repoRoot) {
  const isNew = !existsSync(file);
  const db = new (loadSqlite().DatabaseSync)(file, { timeout: BUSY_TIMEOUT_MS });
  db.exec(SCHEMA);
  if (isNew) {
    try {
      const started = new Date(Date.now() - process.uptime() * 1000).toISOString();
      insertPast(
        db,
        pastEntries(repoRoot).filter((e) => e.time < started),
      );
    } catch (e) {
      console.warn(
        `zymase: could not import past work into the action log (${LOG_PATH}): ${/** @type {Error} */ (e).message}`,
      );
    }
  }
  return db;
}

/**
 * @typedef {object} ActionEntry
 * @property {string} action
 * @property {string} [time] when it happened; now when not given
 * @property {"cli" | "ui" | "import" | "github" | null} [via]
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
    const db = open(file, repoRoot);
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
 * Records each merged factory/ PR of `prs` (`state` MERGED, a `mergedAt` and
 * a `headRefName` beginning `factory/`) in the log of the checkout at
 * `repoRoot` as a `merged` entry, at `mergedAt`, the time GitHub merged it,
 * with `via: "github"`, unless the log has it already: its `source` is
 * `pr:<number>:merged`, and it is inserted with INSERT OR IGNORE, so seeing a
 * merge again adds nothing. Its issue is the number the branch begins with
 * (`factory/<n>-...`), else null; its bundle the one whose record's `prs`
 * lists the PR, else the one that grew from or holds the issue (as
 * `bundleForIssue()` finds it), else null; its details the PR's number,
 * title, url, `branch` and, when known, `base`. A merged PR with no
 * `mergedAt` (a webhook delivery without `merged_at`) is skipped: the next
 * fetch gives its time. `zymase ui` calls it each time its GitHub copy
 * changes (lib/ui-server.mjs). Like `recordAction`, it never throws: a failed
 * write prints one warning.
 * @param {string} repoRoot
 * @param {import("./packet-command.mjs").FactoryPr[]} prs
 */
export function recordMerges(repoRoot, prs) {
  const merged = prs.filter(
    (pr) =>
      pr.state === "MERGED" &&
      typeof pr.mergedAt === "string" &&
      !Number.isNaN(Date.parse(pr.mergedAt)) &&
      pr.headRefName?.startsWith("factory/"),
  );
  if (!merged.length) return;
  const file = path.join(repoRoot, LOG_PATH);
  try {
    const bundles = listBundles(repoRoot);
    mkdirSync(path.dirname(file), { recursive: true });
    const db = open(file, repoRoot);
    try {
      const insert = db.prepare(
        "INSERT OR IGNORE INTO actions (time, action, via, bundle, issue, job, details, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      );
      for (const pr of merged) {
        const m = /^factory\/(\d+)-/.exec(pr.headRefName);
        const issue = m ? Number(m[1]) : null;
        const bundle =
          bundles.find((b) => b.prs.includes(pr.number)) ??
          (issue === null
            ? undefined
            : bundles.find(
                (b) =>
                  (b.idea && "issue" in b.idea && b.idea.issue === issue) ||
                  b.issues.includes(issue),
              ));
        insert.run(
          new Date(/** @type {string} */ (pr.mergedAt)).toISOString(),
          "merged",
          "github",
          bundle?.id ?? null,
          issue,
          null,
          JSON.stringify({
            number: pr.number,
            title: pr.title,
            url: pr.url,
            branch: pr.headRefName,
            ...(pr.baseRefName === undefined ? {} : { base: pr.baseRefName }),
          }),
          `pr:${pr.number}:merged`,
        );
      }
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
 * @typedef {ActionEntry & { time: string, source: string }} PastEntry
 */

/**
 * The entries for work done before the log, each with `via: "import"` and the
 * `source` key that keeps a later import from adding it again. From the times
 * zymase recorded (exact):
 * - `bundle-created` for each record in `.factory/bundles/`, at its
 *   `created` time, with its idea (file or issue) in the details
 *   (`bundle:<id>:created`);
 * - `archived` at a record's `archived` time, when it has one
 *   (`bundle:<id>:archived`);
 * - `build-approved` for each entry of a record's `queue`, at its `approved`
 *   time (`bundle:<id>:queue:<issue>:<approved>`);
 * - `build-started` for each directory in `.factory/runs/` whose name parses
 *   as `<n>-<time>`, at that time, with issue `n` and the bundle its
 *   `result.json` names, when it has one (`run:<dir>:started`).
 *
 * From file times (approximate: the details carry `approximate: true` and the
 * `file` the time was read from):
 * - `build-finished` for each run with a `result.json`, with its `state`, at
 *   that file's modified time (`run:<dir>:finished`);
 * - `idea` for each `.md` idea in `.factory/ideas/`, at the file's creation
 *   time (its modified time where the platform gives none), with the bundle
 *   its bundle line names (`idea:<file>:created`);
 * - `idea-edited` at the idea's modified time, when that is later
 *   (`idea:<file>:modified:<mtime>`);
 * - `draft-finished` for each draft in `.factory/packets/` (each part's
 *   `.md`, not a `.body.md`), at its creation time, with the bundle, issue
 *   and part its marker names (`draft:<file>:created`);
 * - `draft-edited` at the draft's modified time, when that is later: when it
 *   was last changed, by a revise or by hand, which the time cannot tell
 *   apart (`draft:<file>:modified:<mtime>`);
 * - `drafting-session` at each drafting session log's (`<key>.jsonl`)
 *   modified time, the last time a draft, question round or revise ran for
 *   it, with the bundle its stamp names (`session-log:<file>:<mtime>`).
 *
 * A modified-time entry is keyed by that time, so a later import after a
 * later change adds a new entry and keeps the earlier one. A record,
 * `result.json`, idea, draft or log that cannot be read or parsed is skipped
 * with one warning naming it. Nothing is written.
 * @param {string} repoRoot
 * @returns {PastEntry[]}
 */
export function pastEntries(repoRoot) {
  const factory = path.join(repoRoot, ".factory");
  const rel = (/** @type {string} */ file) => path.relative(repoRoot, file);
  const list = (/** @type {string} */ dir) => (existsSync(dir) ? readdirSync(dir).sort() : []);
  /** @param {string} file @param {unknown} e */
  const skip = (file, e) =>
    console.warn(
      `zymase: skipped ${rel(file)} importing past work into the action log: ${/** @type {Error} */ (e).message}`,
    );
  /** @param {unknown} t */
  const iso = (t) =>
    typeof t === "string" && !Number.isNaN(Date.parse(t)) ? new Date(t).toISOString() : null;
  /** A file's creation and modified times; its creation time is its modified time where the platform gives none. @param {string} file */
  const times = (file) => {
    const st = statSync(file);
    const modified = st.mtime.toISOString();
    const born = st.birthtimeMs > 0 ? st.birthtime.toISOString() : modified;
    return { created: born < modified ? born : modified, modified };
  };
  /** @type {PastEntry[]} */
  const entries = [];
  /** @param {Omit<PastEntry, "via">} e */
  const add = (e) => entries.push({ via: "import", bundle: null, issue: null, ...e });

  const bundlesDir = path.join(factory, "bundles");
  for (const name of list(bundlesDir).filter((f) => f.endsWith(".json"))) {
    const file = path.join(bundlesDir, name);
    try {
      const r = JSON.parse(readFileSync(file, "utf8"));
      const created = iso(r?.created);
      if (typeof r?.id !== "string" || !created) throw new Error("it has no id or created time");
      const id = r.id;
      add({
        source: `bundle:${id}:created`,
        time: created,
        action: "bundle-created",
        bundle: id,
        details: { idea: r.idea ?? null },
      });
      const archived = iso(r.archived);
      if (archived)
        add({ source: `bundle:${id}:archived`, time: archived, action: "archived", bundle: id });
      for (const q of Array.isArray(r.queue) ? r.queue : []) {
        const approved = iso(q?.approved);
        if (!approved || !Number.isInteger(q.issue)) continue;
        add({
          source: `bundle:${id}:queue:${q.issue}:${q.approved}`,
          time: approved,
          action: "build-approved",
          bundle: id,
          issue: q.issue,
        });
      }
    } catch (e) {
      skip(file, e);
    }
  }

  const runsDir = path.join(factory, "runs");
  for (const dir of list(runsDir)) {
    const m = /^(\d+)-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/.exec(dir);
    const started = m ? iso(`${m[2]}T${m[3]}:${m[4]}:${m[5]}.${m[6]}Z`) : null;
    if (!m || !started) continue;
    const issue = Number(m[1]);
    const result = path.join(runsDir, dir, "result.json");
    /** @type {{ state?: unknown, bundle?: unknown } | null} */
    let r = null;
    let finished = null;
    if (existsSync(result)) {
      try {
        r = JSON.parse(readFileSync(result, "utf8"));
        finished = times(result).modified;
      } catch (e) {
        skip(result, e);
        r = null;
      }
    }
    const bundle = typeof r?.bundle === "string" ? r.bundle : null;
    add({ source: `run:${dir}:started`, time: started, action: "build-started", bundle, issue });
    if (r && finished)
      add({
        source: `run:${dir}:finished`,
        time: finished,
        action: "build-finished",
        bundle,
        issue,
        details: { state: r.state ?? null, approximate: true, file: rel(result) },
      });
  }

  const ideasDir = path.join(factory, "ideas");
  for (const name of list(ideasDir).filter((f) => f.endsWith(".md"))) {
    const file = path.join(ideasDir, name);
    try {
      const bundle = bundleOf(readFileSync(file, "utf8"));
      const t = times(file);
      const details = { approximate: true, file: rel(file) };
      add({
        source: `idea:${rel(file)}:created`,
        time: t.created,
        action: "idea",
        bundle,
        details,
      });
      if (t.modified > t.created)
        add({
          source: `idea:${rel(file)}:modified:${t.modified}`,
          time: t.modified,
          action: "idea-edited",
          bundle,
          details,
        });
    } catch (e) {
      skip(file, e);
    }
  }

  const packetsDir = path.join(factory, "packets");
  for (const name of list(packetsDir)) {
    const file = path.join(packetsDir, name);
    try {
      if (name.endsWith(".jsonl")) {
        const stamp = readFileSync(file, "utf8")
          .split("\n")
          .find((line) => isLogStamp(line));
        const id = stamp ? JSON.parse(stamp).bundle : null;
        const { modified } = times(file);
        add({
          source: `session-log:${rel(file)}:${modified}`,
          time: modified,
          action: "drafting-session",
          bundle: typeof id === "string" ? id : null,
          details: { approximate: true, file: rel(file) },
        });
      } else if (name.endsWith(".md") && !name.endsWith(".body.md")) {
        const draft = readDraft(readFileSync(file, "utf8"));
        const t = times(file);
        const of = { bundle: draft.bundle, issue: draft.issue };
        const details = { part: draft.part, approximate: true, file: rel(file) };
        add({
          source: `draft:${rel(file)}:created`,
          time: t.created,
          action: "draft-finished",
          ...of,
          details,
        });
        if (t.modified > t.created)
          add({
            source: `draft:${rel(file)}:modified:${t.modified}`,
            time: t.modified,
            action: "draft-edited",
            ...of,
            details: { ...details, note: "last changed" },
          });
      }
    } catch (e) {
      skip(file, e);
    }
  }
  return entries;
}

/**
 * Inserts `entries` into `db`, leaving out each whose `source` is there
 * already, and gives the number added.
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {PastEntry[]} entries
 */
function insertPast(db, entries) {
  const insert = db.prepare(
    "INSERT OR IGNORE INTO actions (time, action, via, bundle, issue, job, details, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  let added = 0;
  for (const e of entries)
    added += Number(
      insert.run(
        e.time,
        e.action,
        "import",
        e.bundle ?? null,
        e.issue ?? null,
        null,
        e.details && Object.keys(e.details).length ? JSON.stringify(e.details) : null,
        e.source,
      ).changes,
    );
  return added;
}

/**
 * Imports the past work of the checkout at `repoRoot` into its log
 * (`pastEntries`), making `.factory/log/` and the database when they are
 * missing, and gives the number of entries added: only those whose `source`
 * the log does not have yet, so a rerun adds only what is new. With `dryRun`
 * it writes nothing and gives the number it would add. `zymase backfill`
 * runs it (lib/backfill.mjs). It throws when the log cannot be written.
 * @param {string} repoRoot
 * @param {{ dryRun?: boolean }} [opts]
 * @returns {number}
 */
export function importPast(repoRoot, { dryRun = false } = {}) {
  const file = path.join(repoRoot, LOG_PATH);
  const entries = pastEntries(repoRoot);
  if (dryRun) {
    const known = new Set(queryLog(repoRoot).map((e) => e.source));
    return new Set(entries.map((e) => e.source).filter((s) => !known.has(s))).size;
  }
  mkdirSync(path.dirname(file), { recursive: true });
  const db = new (loadSqlite().DatabaseSync)(file, { timeout: BUSY_TIMEOUT_MS });
  try {
    db.exec(SCHEMA);
    return insertPast(db, entries);
  } finally {
    db.close();
  }
}
