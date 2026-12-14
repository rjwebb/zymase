# Import past work into the action log

Dec 14, 2026, rjwebb/zymase#190.

The action log (`decisions/2026-12-14-0908-local-action-log.md`) starts
empty, but work done before it left dates on disk. zymase imports them into
the log (`importPast` in lib/log.mjs), so the log is a record of the owner's
work from its start.

- From the times zymase recorded, which are exact: each bundle record's
  `created` and `archived` times and its queued builds' `approved` times,
  and the start time in each run directory's name.
- From file times, which are approximate: when an idea and a draft were made
  and last changed, when a drafting session log was last written, and when a
  run's `result.json` was written. These entries carry `approximate: true` in
  their details. The times cannot tell a revise from an edit by hand, so a
  draft gets only its creation and its last change.
- Each imported entry has `via: "import"` and a `source` key, which keeps a
  later import from adding it again; an entry dated by a modified time is
  keyed by that time, so an import after a later change adds a new entry and
  keeps the earlier one.
- The import runs once when the log is created, so the first command after
  upgrading imports past work without the operator running anything. It
  takes only what is dated before that command started, so the command's
  own action, recorded as it happens, is not imported too. It runs again, in
  full, on each `zymase backfill`, after the bundles it gives old artifacts.
- Nothing is fetched from GitHub, and the files dated from are not changed.
