# Merge Ready to Review into Ready to Build

Dec 15, 2026, rjwebb/zymase#224.

The Bundles board in `zymase ui` had a Ready to Review column between
Drafting and Ready to Build, for drafts not posted yet. It is gone: the
columns are Ideas, Drafting, Ready to Build, Building and Ready to Merge
(`COLUMNS` in ui/src/board.mjs).

- Drafts and posted parts share Ready to Build. When a draft or revise ends,
  its card lands there, in the top row or in its bundle's row.
- A card's step there is Post until its part has an issue, then Build. A
  draft with no issue cannot be built, approved, queued or dragged to
  Building: building still needs an issue.
- Drafts and revisions started from the board are posted automatically
  (rjwebb/zymase#225), so an unposted card in Ready to Build is the
  exception: a draft or revise run from the CLI without `--post`, a draft
  whose post was refused, or a draft from before this change.
- The bundle view's stage strip follows the board's columns, and labels a
  part in Ready to Build "draft" until it has an issue, then "posted".
