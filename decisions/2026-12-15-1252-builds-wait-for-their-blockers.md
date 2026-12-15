# Builds wait for their blockers to merge

Dec 15, 2026, rjwebb/zymase#240.

This supersedes [Stacked builds](2026-12-13-0113-stacked-builds.md).
`zymase build --stack-on` and the web app's stacked "Build all…" are removed.
A packet builds from main only once every issue its Blocked by names is
closed: until then `zymase build` ends NO_OP, and `zymase ui`'s build queue
holds the build (`blocked by #n`).

Builds are fast, so a stack saved little time. And a stack made rebuilding
hard: rebuilding a blocker meant rebuilding every packet stacked on it, which
the station did not do. Built from main, a packet never has to be rebuilt
because its blocker was.

Open stacked PRs are left alone: they are merged or rebased by hand. A queue
entry saved with `stackOn` is built as an unstacked one.
