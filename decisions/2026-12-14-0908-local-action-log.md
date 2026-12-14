# A local action log that sessions cannot read

Dec 14, 2026, rjwebb/zymase#188.

zymase records each action taken with it (an idea written, a draft or revise
session started and finished, check, post, a build started and finished,
archive, unarchive, backfill, and what `zymase ui` approves, stops, answers or
edits) in one SQLite database in the main checkout, `.factory/log/actions.db`
(lib/log.mjs), read and written with Node's built-in `node:sqlite`.

- A database, not a JSON lines file, so the log can be queried (by bundle,
  issue, action or time) with `sqlite3` or any SQLite client, and a CLI
  command and `zymase ui` writing at once wait on SQLite's lock rather than
  interleave. `node:sqlite` needs no npm dependency on Node 24.
- It is local, like the bundle records: nothing about it goes to GitHub.
- Draft and build sessions, and the station's sandboxed checks, are denied
  `.factory/log/` (`readDenials()` and `sandboxReadDenials()` in
  lib/factory.mjs): the log is the owner's record of their work, not context
  for a session. The whole directory is denied, so SQLite's `-wal` and
  `-journal` files are too.
- A failed write warns and never fails the command: the log records the work,
  it does not gate it.
