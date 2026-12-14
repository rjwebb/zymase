# Build sessions may run node and python

Dec 14, 2026, rjwebb/zymase#202; python added by rjwebb/zymase#210.

`node` is on the `zymase build` session's tool list (sessionAllowedTools())
because the sandbox from sessionSettings() and the stripped environment from
sessionEnv(), not the tool list, bound the session.

- The session could already run arbitrary code through Edit plus `pnpm run`
  or `pnpm exec vitest`. Refusing `node` bought no safety; it only pushed the
  session to write permanent tests to learn one-off facts, such as whether
  Node prints a warning when a module loads (PR #200), and to leave what it
  could not check that way in its Uncertainty section.
- The station's rules tell the session to settle a question with a command it
  can run (`node -e`, a package script, a test) before reporting it as
  uncertain.
- The check sandbox (step 4) and the denied tools (sessionDeniedTools()) are
  unchanged.
- `python3` and `python` are allowed for the same reason as `node`. Sessions
  kept trying python for ad hoc bulk edits (70 of 115 runs in one checkout's
  `.factory/runs/`), were refused, and fell back to many Edit calls.
- Python is not a zymase requirement and may be missing on the operator's
  machine, so nothing in the station or its prompt relies on it.
