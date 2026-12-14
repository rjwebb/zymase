# Ignoring all of .factory/ except config.json

Dec 14, 2026, rjwebb/zymase#204.

zymase ignores `.factory/` as a whole, except the station config, with two
`.gitignore` lines, `.factory/*` and `!.factory/config.json`, in this
repository and in what `zymase init` writes (IGNORE_LINES in lib/init.mjs). It
does not list its local directories one by one.

- A list must be kept in step with every directory zymase adds, in two places.
  PR #200 added `.factory/log/` to init's list but not to this repository's
  `.gitignore`; a test run left an untracked `.factory/log/actions.db` that the
  session could neither remove nor ignore, so it claimed ESCALATE and the
  station's checks never ran. With `.factory/` ignored as a whole, a new local
  directory never shows up as an untracked file.
- `.factory/*`, not `.factory/`, so the directory itself is not ignored and the
  negation can re-include `config.json`, which is committed.
- `zymase init` adds the two lines alongside an existing per-directory list
  rather than counting the list as covering them: they do not conflict with it,
  they cover what it lacks, and init never removes or rewrites a line already
  there. A `.factory` or `.factory/` line already covers everything.
