# zymase check type-checks a packet's removals and renames

Dec 15, 2026, rjwebb/zymase#259.

- **A session in a throwaway worktree, not a draft field.** #242 removed
  `readDraft().part`, its Scope missed `lib/log.mjs`, which read it, and the
  build escalated after $18.63 when typecheck failed outside Scope. Searching
  for a name's text misses destructuring, spreads and fields passed on under
  another name; the type checker does not. So `zymase check` makes the
  Suggested fix's removals, renames and signature changes in a detached
  worktree of origin/main under the temporary directory, with a short Claude
  Code session (Read, Edit and Write only, no Bash, no caller updates, no new
  code), runs the repository's `typecheck` script there in the station's
  check sandbox, and reports the files outside Scope it breaks. A list of
  names in the draft would still need a session or a codemod to apply, would
  be missing from issues written by hand or drafted before the field existed,
  and would trust the drafting session's reading a second time.
- **Cost.** About $0.10–$0.60 a check on Sonnet-class models and up to the $1
  cap on Opus at default effort, plus one install with `--prefer-offline` and
  up to two typecheck runs (about a minute on this repository). One escalated
  build like #242's cost $18.63.
- **claude's default model, $1 by default.** The session runs on claude's
  default model unless `--model` is given, capped by `--budget` (default 1).
- **Only in check.** It runs in `zymase check` and the board's Check (with
  the defaults; the board has no fields for it), and never in `post`, `draft
  --post`, `revise --post` or the board's Post. `--no-type-check` skips it. It
  runs only for a packet with no empty required section, no placeholder
  problem and a Scope naming a path, and skips when origin/main has no
  `typecheck` script.
- **✗ and exit 1.** Each error in a file outside Scope that main does not
  already have (the typecheck runs again on the clean worktree to tell) is a
  ✗ line and makes check exit 1, as an empty required section does. A type
  check that could not run is a `!` line and does not change the exit code.
- **The checkout is not touched.** The worktree has no branch, the session's
  edits are set aside with `git reset --hard` and `git clean` in the worktree
  rather than `git stash` (whose stack every worktree shares), and the
  worktree and its scratch directory are always removed, also on a failure,
  a stop, SIGINT or SIGTERM. A worktree a killed check left is removed by the
  next check.
- **Re-initializing srt's sandbox is accepted.** A check under `zymase ui`
  may start the sandbox in a process where a build already started it.
  srt's SandboxManager is then re-initialized with the same repository's
  settings, and each command passes its own `allowWrite`, so
  `lib/sandbox.mjs` does not change.
