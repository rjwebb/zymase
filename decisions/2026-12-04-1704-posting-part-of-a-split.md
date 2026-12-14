# Posting part of a split

Dec 4, 2026, rjwebb/zymase#108.

`zymase post --parts <list>` (such as `--parts 1,3`) posts only the chosen
parts of a split and leaves the others as drafts, so an owner can review a
split and post some of it. Without `--parts`, `post` lints and posts every
part as before.

- Posting part of a split lints only the chosen parts. Every part's file is
  still read, for the bundle and for the issue numbers of parts posted
  earlier, but a part left as a draft may have empty required sections
  without stopping the others.
- A chosen part blocked by a part that is neither chosen nor posted is
  posted, not refused, after a `! part <n> is blocked by part <m>, which
  stays a draft` line before the question. The owner chose the part, and the
  warning says what it waits for.
- A reference to a part that is still a draft is kept as `#part-<n>` in the
  issue until that part is posted. Posting a part then edits again every
  posted part, chosen in that run or earlier, whose draft names it, so the
  reference is filled in. A kept `#part-<n>` does not make `post` exit 1; a
  part posted in the run whose issue number could not be read still does.
