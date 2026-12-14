# Decisions

The station's design decisions, newest last. Issue numbers before zymase had
its own repository refer to [rjwebb/bobnet](https://github.com/rjwebb/bobnet),
where the station began under `scripts/`.

## Packets: Scope, Reproduction and Validation are checked by the station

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

## Everything that runs a session's code runs in a sandbox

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

## Each check gets its own sandbox rules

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

## A station config per repository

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

## The package manager comes from one table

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

## Suppressions, skips and tools escalate whichever tools a repository uses

Nov 30, 2026, rjwebb/bobnet#361.

The station escalates a weakened check whichever linter, type checker or test
runner the repository uses. An added `biome-ignore` or `eslint-disable`
comment (any form) in any file but Markdown escalates, and so does
`@ts-ignore`, `@ts-expect-error` or `@ts-nocheck` in a TypeScript file (`.ts`,
`.tsx`, `.mts`, `.cts`). In a test file, vitest's and Playwright's `.skip(`,
`.only(`, `.todo(`, `.fixme(`, `.skipIf(` and `.runIf(`, Jest's `xit(`,
`xtest(`, `xdescribe(`, `fit(` and `fdescribe(`, and `node:test`'s
`{ skip: … }`, `{ only: … }` and `{ todo: … }` options escalate. The lint,
type and test configuration that escalates includes `eslint.config.*`,
`.eslintrc*`, `jest.config.*` and a `package.json`'s `eslintConfig` and `jest`
fields, beside Biome's, vitest's, TypeScript's and Playwright's files.

A packet may name `tsc` for the station to run, and `vitest` or `jest` only
when the root `package.json` lists it in `dependencies` or `devDependencies`.
The session runs `vitest` and `tsc` through `pnpm exec`, and lints only
through the `lint` script.

## The station is its own package

Nov 30, 2026, rjwebb/bobnet#364.

The station is published as `@rjwebb/zymase`, with `factory` and `packet` as
its two binaries, so any repository can install it as a dev dependency instead
of copying bobnet's `scripts/`. It was extracted from bobnet with its history
(`git filter-repo`), and 0.1.0 is bobnet's station unchanged but for the
command names in its text (`factory`, not `pnpm factory`). The pnpm, Biome and
vitest assumptions it still carries are lifted later in this repository.

## One command

Dec 1, 2026, rjwebb/zymase#6.

The `factory` and `packet` binaries became one, `zymase`, with the subcommands
`draft`, `revise`, `check`, `post` and `build` (`build` is what `factory` was).
The old binaries were removed outright in 0.2.0, a breaking version bump with a
`CHANGELOG.md` entry, rather than kept as aliases or shims that forward to
`zymase`. Only command names changed: the `.factory/` directory, the
`factory/<n>-<slug>` branch prefix, the `factory` label, the
`.github/ISSUE_TEMPLATE/factory.yml` template path, the
`<!-- factory-packet -->` marker and the superseded comment keep their names.

## A local web UI

Dec 1, 2026, rjwebb/zymase#7.

`zymase ui` serves a local web app (a Hono server, `lib/ui-server.mjs`, and a
React app built with Vite, `ui/`) for running several drafts, revisions and
builds at once, following their sessions, and answering draft's questions
away from the terminal that started them.

- **The commands return exit codes and take an I/O object.** `packetCommand()`
  and `build()` used to end with `process.exit()` and talk to the terminal
  directly, so a server running one would die with it. They now resolve with
  their exit code, a nested helper ending one throws an `ExitError` the
  command catches, and every line, question and stream-json event goes
  through an I/O object (`lib/io.mjs`). `terminalIo()` is the I/O they always
  had, and `bin/zymase.mjs` ends the process with the returned code, so the
  CLI's output and exit codes did not change. `runSession()` reports a failed
  `claude` spawn through the same I/O and rejects instead of exiting.
- **Jobs run in the server's process.** A job calls `packetCommand()` or
  `build()` directly with an I/O object that records its events, rather than
  spawning `zymase` as a child and parsing its terminal output; questions
  become events the job waits on until answers are posted. A job that would
  write the same files as a running one (a draft or revise of the same draft,
  a build of the same issue) is refused.
- **Localhost only, with a token.** The server runs `claude` and `gh` with the
  operator's logins, so it listens on `127.0.0.1` only, every API request must
  carry a random token printed at start, and a request whose `Host` is not
  `127.0.0.1:<port>` or `localhost:<port>` is refused, against DNS rebinding.
  There are no accounts and no remote access.
- **Job history is in memory only.** The job list goes when the server stops;
  drafts in `.factory/packets/` and run records in `.factory/runs/` stay on
  disk and are read from there. Cancelling a running job is left out.
- **GitHub's changes come through `gh webhook forward`** (rjwebb/zymase#31).
  The server's in-memory copy of the open issues and `factory/` PRs is kept
  in sync by a repository webhook for the `issues` and `pull_request` events,
  whose deliveries `gh webhook forward` (the `cli/gh-webhook` extension),
  started by `zymase ui`, forwards to `POST /webhook/github` on 127.0.0.1,
  signed with a random secret made at each start. So the server still
  listens on 127.0.0.1 only, and that route takes no delivery without a good
  `X-Hub-Signature-256`; no public endpoint, tunnel service or GitHub App is
  involved, and the copy stays in memory. The costs, accepted: the operator
  installs the extension, needs admin rights on the repository, and only one
  forwarder can run per repository. Without it the copy is fetched as before
  (first request, after post and build jobs, the Refresh button; no timer)
  and the pages say why it is not in sync. GitHub drops the forwarder's
  websocket now and then and gh exits, so `zymase ui` starts it again with
  a doubling wait (1 s to 5 min) rather than giving up; retrying forever
  also means installing the extension later takes effect without a restart.

## zymase ui stops jobs, and keeps its screen in the address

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


## Bundles

Dec 2, 2026.

- **The group is a bundle, and it includes the runs.** An idea can be split
  into several packets by `draft`, or by a later `revise`, and each packet is
  posted as an issue, built in a run and opened as a PR. The group had no
  single name (the code called it a `WorkItem`). It is now a bundle:
  the idea, its packets, their issues, their build runs and their PRs. For
  now a bundle is still keyed by its draft's key; a stored bundle with its
  own ID comes later.
- **Work is renamed Bundles.** The screen lists bundles, so it is named for
  them, at `#/bundles` and `#/bundles/<key>`. `parseRoute()` still reads the
  old `#/work` addresses as the same views, so links already shared open.
  The file names (`ui/src/Work.jsx`, `ui/src/work.mjs` and their tests) stay.
- **A run's evidence is no longer a bundle.** A build run's PR description
  and `result.json` were called its bundle of evidence in the code, so "bundle"
  would have had two meanings. The comments and the test say "evidence"; the text a run writes
  is unchanged.
- **A bundle is a record file and an ID on each local artifact.** Each bundle
  has a UUID, minted when zymase makes its first artifact (for a local idea,
  `zymase idea`), and a record of its own, `.factory/bundles/<id>.json`, that
  lists its idea, packets, issues, logs, images, runs, branches, worktrees
  and PRs. The record is the index; the ID stamped on each local artifact
  (an idea file's last line is `<!-- zymase-bundle <id> -->`, which readers
  strip so the first line stays the title) lets any artifact name its bundle
  without a search. A file per bundle, rather than one index, keeps writes to
  different bundles apart.
- **Bundles are local only.** The point of the ID is to link artifacts on
  this machine, so `.factory/bundles/` is ignored by git, and posted issues,
  PRs and comments carry no bundle ID. A GitHub issue only listed as an idea
  gets no ID; its bundle is minted when it is drafted or built.
- **A bundle has a view of its own** (Dec 2, 2026, rjwebb/zymase#50). It
  opens at `#/bundle/<id>` from its idea's title on the list, rather than as
  a panel under the whole list, so it can be linked to and read without the
  list, the stage chips and the New idea box above it. `parseRoute()` still
  reads the old `#/bundles/<key>` and `#/work/<key>` as that view, so links
  already shared open it; nothing writes them any more.
- **Archiving closes only the issues, as not planned** (Dec 2, 2026,
  rjwebb/zymase#54). Archiving a bundle (`zymase archive`) marks its record
  `archived` and closes its issues with `--reason "not planned"`, so a
  dropped idea leaves GitHub's open list too. It leaves the bundle's PRs
  alone (closing one is a separate call the operator may not want), adds no
  comment or label, and still writes no bundle ID. The record is archived
  before any `gh` call, so a failed close can be retried by archiving again.
  Unarchiving only clears the field and does not reopen the issues: reopening
  is a decision about each issue, made on GitHub.
- **A finished split is reviewed before it is posted** (Dec 4, 2026,
  rjwebb/zymase#109). While no part of a split is posted (the bundle is not
  archived, has two or more parts and every part has a draft), its view is a
  review screen instead of one panel per part: the title with "Draft ready ·
  n parts" and the draft's time and cost, a line saying nothing is on GitHub
  yet, the parts on the left with a checkbox each (ticked at first) and a
  note on their Scope's size, the chosen part's draft on the right with
  Edit, Revise and "Check against code", and at the bottom "Post n issues"
  and "Keep as draft". Post runs one `post --yes --parts` job (no `--parts`
  when every part is ticked) after saving unsaved edits, then goes to the
  board. A ticked part blocked by an unticked one is warned about, not
  stopped: it keeps `#part-<n>` until that part is posted. Unticked parts
  stay drafts in the bundle's row on the board, where Post on a draft part's
  card posts that part alone (`--parts <n>`); while the bundle is still
  under review, its card offers "Review…" (the bundle's view) instead of
  Post. GET /api/packets gives each draft its `scope` paths and the
  `blockedByParts` its Blocked by names, for the notes and warnings.
- **A bundle's record keeps what drafting took.** The record's `draft` is
  `{ cost, ms }`, summed over a session's rounds (`total_cost_usd` and
  `duration_ms` of each result), or null; a record without the field reads as
  null, and drafts made before it are not filled in, so their heading leaves
  the time and cost out. `draft`, with `--force` too, starts the totals again
  from that session, since the draft it writes is new; `revise` adds its
  session to them, since it changes the same draft. A job's cost in the
  server's memory was not enough: it is lost on restart.

## zymase ui drops its token

Dec 2, 2026, rjwebb/zymase#58.

- **No token; localhost and the Host check stay.** `zymase ui` no longer
  makes a random token, puts it in the URL, or answers an API request
  without it with 401. The token got in the way of testing: opening
  `http://127.0.0.1:4747/` directly, calling the API with curl, or driving
  the app from a test all needed it first, and `--watch` had to carry it
  across restarts. The server still listens on 127.0.0.1 only, and a request
  whose `Host` is not `127.0.0.1:<port>` or `localhost:<port>` still gets
  403, against DNS rebinding. The API has no other auth; proper auth comes
  when zymase is deployed for production, not as another secret here.

## The issue template ships with the station

Dec 4, 2026, rjwebb/zymase#2.

The factory issue template, `.github/ISSUE_TEMPLATE/factory.yml`, is
generated from `SECTION_ORDER` (`issueTemplate()` in `lib/factory.mjs`), with
each section's description in a table beside it, its id the kebab-case of its
label, and `required: true` on exactly the `REQUIRED_SECTIONS`. So the
packet's sections are defined once, in the station, and a test holds this
repository's copy equal to the generated text byte for byte. `zymase init`
writes it, with a starter `.factory/config.json`, into a repository that
takes up the station, leaving a file that exists unless `--force` is given,
instead of the operator copying the template from another repository and
writing the config from the README. `zymase draft` still reads the target
repository's own copy, which may have drifted; `templateSections()` reads a
template's labels and required fields so that drift can be found.

## Posting part of a split

Dec 4, 2026, rjwebb/zymase#108.

`zymase post --parts <list>` (such as `--parts 1,3`) posts only the chosen
parts of a split and leaves the others as drafts, so an owner can review a
split and post some of it. Without `--parts`, `post` lints and posts every
part as before.

- Posting part of a split lints only the chosen parts. Every part's file is
  still read, for the bundle and for the issue numbers of parts posted
  earlier, but a part left as a draft may have empty required sections
  without stopping the others.
- A chosen part blocked by a part that is neither chosen nor posted is
  posted, not refused, after a `! part <n> is blocked by part <m>, which
  stays a draft` line before the question. The owner chose the part, and the
  warning says what it waits for.
- A reference to a part that is still a draft is kept as `#part-<n>` in the
  issue until that part is posted. Posting a part then edits again every
  posted part, chosen in that run or earlier, whose draft names it, so the
  reference is filled in. A kept `#part-<n>` does not make `post` exit 1; a
  part posted in the run whose issue number could not be read still does.

## Behaviour is documented next to the code

Dec 11, 2026, rjwebb/zymase#149.

README.md had grown to over 1,200 lines describing every behaviour of zymase,
so nearly every packet had to edit it: it was in Scope for 70 of 71 factory
packets, and 125 of 265 nearby pairs of packets built from the same `main`
conflicted on it, mostly in the Web UI's Bundles bullet (about 62 pairs) and
API route table (33). That kept bundles from being built in parallel.

Each behaviour is now written where it is implemented: what a subcommand does
and its options in its commander `--help` text in `bin/zymase.mjs`; how a
`zymase build` run goes in the module comment of `lib/build.mjs`; the station
config's fields on `DEFAULT_CONFIG` in `lib/factory.mjs`; drafting, revising,
checking and posting packets on the functions in `lib/packet-command.mjs` and
its helpers; each API route above its handler in `lib/ui-server.mjs`; and each
screen's behaviour on the component or function in `ui/src/` that implements
it. README.md keeps only what zymase is, installing, upgrading, requirements,
a pointer to `zymase --help` and the code comments, and how to develop it. A
change to a behaviour now edits the comment beside the code it changes, which
two unrelated changes rarely share.

## No changelog

Dec 12, 2026, rjwebb/zymase#168.

CHANGELOG.md was removed because every behaviour change added a bullet at the
same spot under its unreleased heading, so builds of unrelated issues
conflicted on it when they merged. Nothing read it. The git history and the
release tags `v0.1.0` to `v0.3.0` record the changes, and release notes come
from `gh release create --generate-notes` or the git log at release time. The
unreleased entries since 0.3.0 were dropped, not moved: the commits and PRs
since `v0.3.0` cover them. A breaking change that needs upgrade steps adds them
to README.md's Upgrading section. Keeping a frozen copy of the file, or a
directory of one file per change, was considered and not chosen.

## A queue of approved builds in zymase ui

Dec 12, 2026, rjwebb/zymase#164.

Approving a packet and building it were one step, so a user who approved a
packet while something blocked it or would conflict with it had to come back
later to build it. `zymase ui` now keeps a queue of approved builds
(`lib/ui-queue.mjs`) and starts each one itself once it can.

- A conflict is judged by Scope overlap (`scopesOverlap()` in
  `lib/factory.mjs`) with the builds running or waiting, the open factory PRs
  and the entries started earlier in the same pass. Every shared path counts,
  `CHANGELOG.md` and other files that nearly every packet names included;
  there is no exemption list. In a repository where every packet names such a
  file, queued builds run one at a time.
- An unknown Scope counts as a conflict: an entry with no local draft waits,
  and a running build or open PR whose issue has no local draft overlaps
  every entry.
- There is no limit on builds running at once beyond the conflict check, and
  no setting for one: entries whose Scopes do not overlap build side by side.
- The queue lives in the local bundle records (an optional `queue` field,
  `lib/bundle.mjs`), so approvals survive a restart, and it runs only while
  `zymase ui` runs. There is no background service and no CLI subcommand for
  it.

## Stacked builds

Dec 13, 2026, rjwebb/zymase#180.

`zymase build <n> --stack-on <p>` builds issue n on top of issue p's open
factory PR, so a bundle's parts can be built as a stack of PRs instead of one
at a time after each merge.

- The run branches from the parent's open factory PR branch (`factory/<p>-…`)
  and opens its PR against that branch. Its Scope, escalation and test checks
  are taken against that branch, so they see only the child's changes.
- While issue p is open with no open factory PR, or more than one, the run
  ends NO_OP in step 1, before any worktree: there is nothing to stack on yet,
  or no way to tell which. It does not escalate or fail; the queue in
  `zymase ui` waits for the parent's PR before it starts a stacked build.
- Once issue p is closed, its work is merged and the run builds from main as
  before.
- Stacked on p's PR, a "Blocked by" naming p does not stop the run; any other
  open blocker still does.
- The station does not rebase or restack a child when its parent's PR changes
  or merges. GitHub retargets the child's PR to main when the parent's branch
  is deleted on merge.

## Brainstorming an idea before drafting it

`zymase brainstorm` is a separate subcommand from `draft`, not a mode of it,
because the two sessions have different jobs. Brainstorm elicits the problem:
what it is, when it happens, how often, how painful, who is affected, how it is
handled today and what the owner proposes. Draft decides the change. Draft's
questions are one-line decisions with a guess; brainstorm's are open questions,
and its answer is an idea under fixed headings, not a packet.

- It runs until the owner ends it (Ctrl-D, or a round with every answer
  empty), or until the session has nothing left to ask. There is no round
  limit, unlike draft's five: only the owner knows when the idea says enough.
- It writes the improved idea over the idea file's text, keeping the bundle
  line, so the idea keeps its bundle and its stage. The original text is not
  kept in the file or beside it; it survives only in the session log
  (`.factory/ideas/<key>.jsonl`), so there is one idea file to edit and draft.

## Build sessions may run node

Dec 14, 2026, rjwebb/zymase#202.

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

## Ignoring all of .factory/ except config.json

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

## A local action log that sessions cannot read

zymase records each action taken with it (an idea written, a draft or revise
session started and finished, check, post, a build started and finished,
archive, unarchive, backfill, and what `zymase ui` approves, stops, answers or
edits) in one SQLite database in the main checkout, `.factory/log/actions.db`
(lib/log.mjs), read and written with Node's built-in `node:sqlite`.

- A database, not a JSON lines file, so the log can be queried (by bundle,
  issue, action or time) with `sqlite3` or any SQLite client, and a CLI
  command and `zymase ui` writing at once wait on SQLite's lock rather than
  interleave. `node:sqlite` needs no npm dependency on Node 24.
- It is local, like the bundle records: nothing about it goes to GitHub.
- Draft and build sessions, and the station's sandboxed checks, are denied
  `.factory/log/` (`readDenials()` and `sandboxReadDenials()` in
  lib/factory.mjs): the log is the owner's record of their work, not context
  for a session. The whole directory is denied, so SQLite's `-wal` and
  `-journal` files are too.
- A failed write warns and never fails the command: the log records the work,
  it does not gate it.
- Work done before the log is imported into it (`importPast()`), once when
  the database is made and again by `zymase backfill`, so the log does not
  start empty. It is imported from the times zymase recorded: bundle records
  (created, archived, builds approved in a queue) and run directory names
  (when each build started).
- It is also imported from file times (ideas, drafts, drafting session logs
  and each run's `result.json`), since those hold no times of their own; such
  entries are marked `approximate: true`. A file's times give only when it was
  made and last changed, so a revise is not told from an edit by hand.
- Each imported entry is marked `via: "import"` and has a unique `source`
  key, so running the import again adds only what is new.
