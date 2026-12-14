# Packets: Scope, Reproduction and Validation are checked by the station

Nov 23, 2026, rjwebb/bobnet#273.

The station checks a packet's Scope, Reproduction and Validation itself. Scope
is the paths in backticks under it; a run that changes a file outside them
escalates, and a Scope with no path escalates before a session. After a
`PR_READY` claim the station runs the `pnpm` commands in backticks under
Reproduction and Validation that are tests, lint, typecheck or checks, written
as plain words, and they must pass like its own checks. It runs nothing else
from an issue body, so issue text cannot start a deploy, a browser run or a
test generator. It does not run the Reproduction on `main` first, since a
test-first packet's reproduction passes there until the session writes the
test.
