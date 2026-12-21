# Screenshots for UI changes

Dec 21, 2026, rjwebb/zymase#266.

- **The station takes them, with the repository's own command.** A
  repository opts in with `screenshots: { paths, args, allowMachLookup }` in
  `.factory/config.json`. When a branch's changed files match `paths`, the
  station runs `pnpm <args>` as its `screenshots` check, after the change. The
  session does not take them, and zymase ships no screenshot tool and no
  browser: what a screenshot shows is the repository's business.
- **A UI change must have screenshots.** When the config names the command
  and the change touches UI files, a command that fails, or writes no PNG or
  JPEG into `ZYMASE_SCREENSHOTS_DIR`, is a failed check. Like any other, it
  goes back to the session in a repair round, and a run that still fails ends
  RETRYABLE_FAILURE.
- **Kept locally, attached to the PR.** The images are copied into the run's
  directory (`.factory/runs/<run>/screenshots/`), listed in the PR
  description (the evidence), and attached with `gh pr create --attach`, once
  per file. They are pushed to no branch and posted as no separate comment. A
  draft PR from an ESCALATE run gets them too. Without `--post` the printed
  publish line stays as it was and attaches none.
- **The browser runs in the check sandbox.** The command has no network but
  local ports and writes only what any other check may. On macOS a browser
  needs mach-service lookups that the sandbox denies, so the operator lists
  them in `screenshots.allowMachLookup`, found from the sandbox's violation
  lines in check-screenshots.log after a trial run. Only the screenshots
  command gets them, for its own run; every other check keeps none. zymase
  ships no list of its own: which services a browser needs depends on the
  browser and its version.
