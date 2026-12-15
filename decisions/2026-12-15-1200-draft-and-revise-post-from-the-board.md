# Draft and revise post from the board

Dec 15, 2026, rjwebb/zymase#225.

A drafted packet should go straight to Ready to Build, and a revised one
should leave its issue matching the latest revision, without a separate
Post step.

- The board in `zymase ui` posts every draft and revise it starts: its
  draft and revise forms (the confirm dialog's Draft step and the new idea
  form's "draft now" included) have a post option that starts on
  (`FIELDS` in ui/src/options.mjs), which sends `--post`. When the job ends,
  the draft is posted as `zymase post <draft> --yes` posts it: every part
  of a split, part 1 to the draft's issue, a part whose marker names an
  issue updating it, and the others opening new issues. So a drafted packet
  lands in Ready to Build with its issue, and its next step is Build.
- Post's lint still stands: a draft with an empty required section is not
  posted, the job exits 1, and the draft stays an unposted card with Post as
  its step.
- At the terminal, `zymase draft` and `zymase revise` post only with
  `--post`; without it they write the draft and print the `zymase post`
  step as before. There is no `--no-post`.
- Posting does not start a build. Building stays a separate, approved step.
