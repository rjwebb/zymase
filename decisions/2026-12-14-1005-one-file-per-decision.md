# One file per decision

Dec 14, 2026, rjwebb/zymase#214.

Design decisions were sections of one file, `DECISIONS.md`, newest last, so
every packet that recorded a decision named it in its Scope. `zymase ui`'s
build queue counts every shared path as a conflict, so those packets were
built one at a time, and builds made from the same `main` conflicted at the end
of the file when they merged, as README.md and CHANGELOG.md had before.

- Each decision is now its own file under `decisions/`, named
  `YYYY-MM-DD-HHMM-<slug>.md` from the UTC date and time it is written, and a
  packet that records one names that file in its Scope, not `decisions/`.
- The time in the name keeps decisions from the same day in order when the
  directory is listed by name.
- The sections already in `DECISIONS.md` were moved unchanged but for their
  heading level, each named from the commit that first added its heading. The
  seven from bobnet arrived together in the repository's first commit, so they
  are named from their own date lines instead, with times that keep their
  order. The two sections with no date line were given one from their commit
  and issue.
- An index file was not chosen: it would be a new shared file that every
  decision packet edits. `decisions/README.md` says how to add a decision and
  lists none.
- `test/decisions.test.mjs` keeps the naming in place: no `DECISIONS.md`, and
  every file but the README named with a real date and time and starting with
  an H1.
