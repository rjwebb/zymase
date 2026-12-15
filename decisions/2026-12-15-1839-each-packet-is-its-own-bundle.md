# Each drafted packet is its own bundle

Dec 15, 2026, rjwebb/zymase#242.

This supersedes the split bullets of [Bundles](2026-12-02-1426-bundles.md)
and [Posting part of a split](2026-12-04-1704-posting-part-of-a-split.md).
A split grouped packets as one thing when they were separate pieces of work;
the only relationship between packets that matters is Blocked by.

- Every packet merges on its own and leaves main green (lint, typecheck and
  test pass after it alone). The drafting session answers with more than one
  packet only when the idea is really several ideas.
- Each packet is its own draft, key and bundle: the first is `<key>.md`, each
  other one a sibling `<key>-<n>.md` with a bundle record of its own, revised,
  checked, posted, built and archived on its own. A sibling's record has
  `idea: null` and `from`, the idea it was drafted from, kept for history
  only: nothing groups, orders or looks up bundles by it.
- A packet blocked by a sibling that is not posted yet names it as
  `#draft-<key>`. Posting a draft fills each placeholder naming a posted draft
  in with its issue number, and once a draft opens an issue, every posted
  draft naming it has its issue edited to fill the number in. `check` and
  `post` refuse a placeholder naming no draft.
- There is no keep-the-split question, no `split_reason`, no
  `post --parts`, no swimlane rows and no split review screen in the web app,
  which shows one card per packet with what blocks it.
- `zymase unsplit` migrates the splits drafted before this, once: each later
  part gets its own bundle, with its draft, issue, runs, branches, worktrees,
  PRs and queued builds. The README's upgrade step is the only guard for
  splits not yet migrated; neither `zymase ui` nor `zymase doctor` warns
  about them.
