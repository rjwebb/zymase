# A station config per repository

Nov 30, 2026, rjwebb/bobnet#359.

`factory` and `packet` work on the git checkout they run in and on its GitHub
repository (`gh repo view`), and keep in their code only what holds in any
repository: the generic escalation rules (CI, agent settings, lint, type and
test configuration, dependencies and package scripts, the station config
itself), the home-directory credentials and `.env` files no session or check
may read, the lint, typecheck and test checks, and the generic session rules.

What is particular to a repository is in its `.factory/config.json`: extra
escalating paths, secret paths, checks, packet commands never run, the
operator steps command and a rules file for the prompt. A missing file means
the generic defaults alone; a malformed field stops the run. The config is
read from the checkout the station runs in, not the run's worktree, so a
session cannot change the rules it is judged by, and a change to the config or
its rules file escalates. The functions that use it take it as an argument, so
the tests pass a fixture config or none. This is what let the station leave
bobnet as its own package (rjwebb/bobnet#364) without editing its code.
