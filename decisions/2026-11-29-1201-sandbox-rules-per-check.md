# Each check gets its own sandbox rules

Nov 29, 2026, rjwebb/bobnet#335.

Each of the station's checks gets its own `srt` filesystem rules. Lint and the
read-only checks may write only the run's `sandbox/` directory, so they can
only report. Typecheck, test and the packet's commands may also write build
output in the worktree, but not `.git` or `.claude`, and fail if they leave a
tracked or untracked file changed. No check writes to the package manager's
store or cache. A `.gitignore` change (Biome reads it) and an added
`biome-ignore` comment escalate, since either changes what lint checks. srt
keeps one sandbox per process, so a step that needs different rules stops the
checks' sandbox and starts it again after.

In bobnet the same decision added a blind-test generator step, run with a
masked Claude credential in a separate sandbox; that step is bobnet's and is
not part of zymase.
