# Draft and revise post from the board

Dec 15, 2026, rjwebb/zymase#225.

A packet drafted or revised from the Bundles board in `zymase ui` used to stay
a local draft until someone pressed Post. Now:

- The board posts every draft and revise it starts. The draft and revise
  forms, the confirm dialog's Draft step and the new idea form's "draft now"
  send `post: true` by default (`FIELDS` in ui/src/options.mjs), which runs
  the command with `--post`. A drafted packet then lands in Ready to Build
  with its issue (every part of a split), and a revised one's issues match
  its latest revision. The form's post switch can turn it off for one job.
- At the terminal, `zymase draft` and `zymase revise` post only with
  `--post`; there is no `--no-post`, and without `--post` they are unchanged.
- `--post` posts as `zymase post <draft> --yes` does, with its own `post`
  entry in the action log. A draft with an empty required section is not
  posted: the command exits 1 and the draft stays an unposted card with Post
  as its step.
- Posting never starts a build. Building stays a separate, approved step.
