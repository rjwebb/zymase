# Removing brainstorm

Dec 15, 2026, rjwebb/zymase#255.

`zymase brainstorm` is gone. The owner did not use it: ideas are now worked
out in a Claude Code conversation and then written up with `zymase idea` and
`zymase draft`, so a separate session that asks about an idea's problem round
by round added nothing.

The subcommand is removed, and with it the web app's brainstorm form and the
answers route's `end` flag (#254). `io.ask()` loses its `intro` option, since
draft and revise always ask under `DRAFT_ASK_INTRO`, and its `ended` flag,
which only brainstorm read. Ctrl-D at the terminal still leaves the remaining
answers empty.

`decisions/2026-12-13-1219-brainstorming-before-drafting.md` is kept as the
record of why brainstorm was added.
