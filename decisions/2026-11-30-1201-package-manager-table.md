# The package manager comes from one table

Nov 30, 2026, rjwebb/bobnet#360.

The station's package-manager commands come from one table,
`PACKAGE_MANAGERS` in `lib/package-manager.mjs`, keyed by the manager detected
in the repository: the install, the session's allowed and denied commands, the
store and cache its sandbox may write to, the lockfile, configuration files
and `package.json` field whose change escalates, and the binary and workspace
flags of the packet commands the station runs.

The manager is the one the root `package.json`'s `packageManager` field and
the root lockfile (`pnpm-lock.yaml`, `package-lock.json` or `yarn.lock`) agree
on; either alone also names it. A field and a lockfile that disagree, more
than one lockfile, neither, or a manager with no entry stops `factory` and
every `packet` subcommand with exit 1 before they do anything, since a guess
would run the wrong install and let the session use the wrong commands. pnpm
is the only entry.
