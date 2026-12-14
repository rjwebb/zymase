# Decisions

The station's design decisions, one file per decision. Issue numbers before
zymase had its own repository refer to
[rjwebb/bobnet](https://github.com/rjwebb/bobnet), where the station began
under `scripts/`.

## Adding a decision

Add a new file, `decisions/YYYY-MM-DD-HHMM-<slug>.md`, named from the UTC date
and time it is written and a few words of its heading in lower-case kebab case.
The time keeps decisions from the same day in order when the directory is
listed by name. The file holds:

- the decision's heading as a `# ` H1;
- a date-and-issue line, such as `Dec 14, 2026, rjwebb/zymase#214.`;
- the body.

A packet that records a decision names that file's own path in its Scope, not
`decisions/`: a directory overlaps every file under it, so naming it would make
every decision packet conflict in `zymase ui`'s build queue again.

There is no index of the decisions here or elsewhere; list the directory
instead. An index would be one more file that every decision packet edits.
