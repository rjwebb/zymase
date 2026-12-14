# A queue of approved builds in zymase ui

Dec 12, 2026, rjwebb/zymase#164.

Approving a packet and building it were one step, so a user who approved a
packet while something blocked it or would conflict with it had to come back
later to build it. `zymase ui` now keeps a queue of approved builds
(`lib/ui-queue.mjs`) and starts each one itself once it can.

- A conflict is judged by Scope overlap (`scopesOverlap()` in
  `lib/factory.mjs`) with the builds running or waiting, the open factory PRs
  and the entries started earlier in the same pass. Every shared path counts,
  `CHANGELOG.md` and other files that nearly every packet names included;
  there is no exemption list. In a repository where every packet names such a
  file, queued builds run one at a time.
- An unknown Scope counts as a conflict: an entry with no local draft waits,
  and a running build or open PR whose issue has no local draft overlaps
  every entry.
- There is no limit on builds running at once beyond the conflict check, and
  no setting for one: entries whose Scopes do not overlap build side by side.
- The queue lives in the local bundle records (an optional `queue` field,
  `lib/bundle.mjs`), so approvals survive a restart, and it runs only while
  `zymase ui` runs. There is no background service and no CLI subcommand for
  it.
