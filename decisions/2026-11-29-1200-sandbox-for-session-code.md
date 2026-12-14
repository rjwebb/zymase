# Everything that runs a session's code runs in a sandbox

Nov 29, 2026, rjwebb/bobnet#322.

Everything the factory runs that executes code a session wrote runs in a
sandbox. The session's own Bash sandbox is turned on by the station's
settings, with no command exempt and no way to run one outside it; its Edit
and Write reach only the worktree, its `pnpm exec` only `vitest`, `tsc` and
`biome`, and its reads none of the operator's credentials. The station's
checks (lint, typecheck, test, the config's checks and the packet's commands)
run under `srt`, the sandbox Claude Code's Bash tool is built on, with no
network but local ports and the session's stripped environment; a machine
that cannot start it ends the run before any session.

The paths that decide what a passing check means escalate like specs do: the
station's own code, agent settings and `CLAUDE.md`, the lint, type and test
configuration, the test harness, package scripts, deleted test files and added
skips. A rename counts at both of its paths. A packet with a repeated section,
or a Scope glob that matches every directory, escalates before a session. The
run's branch is `factory/<n>-<slug>`, a prefix no person's branch uses.
