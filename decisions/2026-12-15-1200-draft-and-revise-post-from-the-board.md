# Drafts and revisions from the board are posted

Dec 15, 2026, rjwebb/zymase#225.

A drafted packet should land in Ready to Build with its issue, ready to be
built, without a separate Post step.

- The Bundles board in `zymase ui` posts every draft and revise it starts:
  its draft and revise forms (and the confirm dialog's Draft step and the new
  idea form's "draft now") send `post: true` by default, which runs
  `zymase draft --post` or `zymase revise --post`. A drafted packet lands in
  Ready to Build with its issue, and a revised one's issues match the latest
  revision.
- `--post` posts as `zymase post <draft> --yes` does: every part of a split,
  each part whose marker names an issue updating it and the others opening
  new issues. A draft with an empty required section is not posted; the
  command exits 1 and the draft stays an unposted card with Post as its step.
- At the terminal, `zymase draft` and `zymase revise` post only with
  `--post`. Without it they are unchanged, and there is no `--no-post`.
- Posting never starts a build. Building stays a separate, approved step.
