# zymase ui stops jobs, and keeps its screen in the address

Dec 2, 2026.

- **Jobs can be stopped.** The first version left cancelling out. A build
  that goes wrong spends until its budget runs out, and the only way to stop
  it was Ctrl-C on the server, which ends every job. A job's I/O now carries
  an `AbortSignal`; `runSession()` stops `claude` on it as on its timeout
  (SIGTERM, then SIGKILL) and `checkCommand()` kills the check's process
  group, and each then throws an `ExitError(130)`, so the command ends through
  the path every other early exit takes. A question the job waits on is
  answered with the stop. Work between those points (`git`, `gh`, the
  install) runs to its end first, so stopping can take a moment, and a
  stopped build leaves its worktree and branch and writes no run record; the
  next build of the issue needs `--force`, as after a crash.
- **The screen is in the hash.** A hash route (`#/work/<key>`) needs no server
  change, keeps the token handling (`?token=` in the query) as it was, and
  gives reloads, Back and links. Leaving a screen with unsaved draft edits
  asks first, with the browser's own confirm, since a hash change cannot be
  held back.
- **Ideas is folded into Work.** Work already listed every local idea and
  every open issue with no draft; the Ideas screen's only other part was the
  box that adds an idea, which is now on Work.
