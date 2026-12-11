# zymase

A factory station for GitHub repositories. `zymase build` works one GitHub
issue, written as a task packet, through one headless Claude Code session to
exactly one terminal state: `PR_READY`, `NO_OP`, `ESCALATE` or
`RETRYABLE_FAILURE`. `zymase draft`, `zymase revise`, `zymase check` and
`zymase post` draft, revise, check and post those packets.

Version 0.1.0 was the station as it ran inside bobnet, moved out unchanged
apart from the command names; 0.2.0 gathers its two commands into one,
`zymase`. It still assumes a pnpm repository that lints
with a `lint` script, type-checks with `typecheck`, tests with `test` (vitest),
and keeps a factory issue template at `.github/ISSUE_TEMPLATE/factory.yml`
(see [Requirements](#requirements)).

## Installing

Add it as a dev dependency of the repository it works on, at an exact version:

```sh
pnpm add --save-dev --save-exact @rjwebb/zymase
```

and run it as `pnpm exec zymase <subcommand>` from anywhere in the checkout; no
package script is needed. The subcommands are `init`, `idea`, `draft`,
`revise`, `check`, `post`, `build`, `archive`, `unarchive`, `backfill`,
`doctor` and `ui`, and `pnpm exec zymase --help` lists them.

Then set the repository up with

```sh
pnpm exec zymase init
```

which writes the factory issue template, `.github/ISSUE_TEMPLATE/factory.yml`,
and a starter station config, `.factory/config.json`, with every field at its
default (see "Station config"). It leaves a file that exists as it is, saying
so (`left .factory/config.json: it exists; --force overwrites it`), and
`--force` writes over it. It also adds zymase's local directories,
`.factory/packets/`, `.factory/ideas/`, `.factory/runs/` and
`.factory/bundles/`, to the root `.gitignore` (making it if needed), each
that it does not already ignore, under a `# zymase's local files` line, and
says so (`added … to .gitignore`, or `left .gitignore: it ignores zymase's
local files`). It needs no package manager, calls no git or gh, and exits 1
outside a git checkout.

Then check that the repository and this machine are ready for the station
with

```sh
pnpm exec zymase doctor
```

which checks each item under "Requirements" before a `zymase build` run would
find it partway through: the root `lint`, `typecheck` and `test` scripts, the
package manager, `.factory/config.json` (a missing one passes, as the
defaults), the issue template's sections and required flags, `gh auth status`
and `gh repo view`, `claude` on PATH (looked up, not run), and whether `srt`
can start the sandbox the checks run in. It prints a line per check to
stdout, `✓ <name>`, or `✗ <name>: <what is wrong>` followed by an indented
line saying what to do, and
exits 1 when any check fails (or outside a git checkout), 0 otherwise.

### Upgrading from 0.1.0

0.2.0 replaces the `factory` and `packet` commands with `zymase`, and keeps no
alias for them: the `packet` subcommands `draft`, `revise`, `check` and `post`
are now `zymase draft|revise|check|post`, and `factory` is `zymase build`. Change
package scripts and other invocations to `pnpm exec zymase <subcommand>`. See
[CHANGELOG.md](CHANGELOG.md).

### Requirements

`zymase doctor` checks each of these but Node's version, whether `claude` is
signed in (it only looks `claude` up on PATH) and whether pnpm itself is
installed (it reads the `packageManager` field and the lockfiles).

- Node 24 or later.
- pnpm, named by the root `package.json`'s `packageManager` field, a root
  `pnpm-lock.yaml`, or both. It is the only package manager the station
  supports so far (see "Factory runs").
- Root `lint`, `typecheck` and `test` package scripts, which the station runs
  as its checks.
- The factory issue template at `.github/ISSUE_TEMPLATE/factory.yml`, which
  `zymase init` writes. It is generated from the packet's sections
  (`issueTemplate()` and `SECTION_ORDER` in `lib/factory.mjs`), and
  `zymase draft` gives the repository's copy to the session.
- `claude` (Claude Code), signed in with `/login`, and `gh`, signed in.
- To run the checks sandboxed: `sandbox-exec` on macOS (built in), or
  `bubblewrap`, `socat` and `ripgrep` on Linux.

## Station config

What is particular to a repository is in its `.factory/config.json`, read from
the checkout the command runs in (`loadConfig()` in `lib/factory.mjs`), never
from a run's worktree, so a session cannot change the rules it is judged by.
`pnpm exec zymase init` writes a starter one with every field at its default
(`STARTER_CONFIG` in `lib/init.mjs`), to fill in. Every field is optional. Without the file the generic rules alone apply, and a
malformed field stops the run with a message naming it.

```json
{
  "escalate": [
    { "kind": "deploy config", "paths": ["**/wrangler.toml"] },
    { "kind": "migration", "paths": ["**/migrations/"] },
    { "kind": "station or agent settings", "paths": ["scripts/"] }
  ],
  "denyRead": [".dev.vars", "**/.dev.vars", ".certs/"],
  "checks": [
    { "name": "config", "args": ["run", "check-config", "--allow-operator-steps"], "readOnly": true }
  ],
  "skipCommands": [
    { "command": "e2e", "reason": "a browser test: CI's e2e job runs it" },
    { "command": "register-client", "reason": "an operator step, for after the PR" }
  ],
  "operatorSteps": { "cmd": "node", "args": ["scripts/check-config.mjs", "--json"] },
  "rules": ".factory/rules.md"
}
```

- `escalate`: `[{ kind, paths }]`, paths and globs whose change escalates
  (step 5 of "Factory runs"), in addition to the generic ones.
- `denyRead`: repository-relative secret paths and globs the session and the
  checks may not read (steps 3 and 4).
- `checks`: `[{ name, args, readOnly }]`, station checks run after lint,
  typecheck and test, `args` being the words after the package manager's
  binary (`pnpm <args>`). A `readOnly` one writes nothing but the run's
  scratch directory (step 4). `lint`, `typecheck`, `test` and `operator-steps` are
  the station's own names and cannot be used.
- `skipCommands`: `[{ command, reason }]`, the first word after `pnpm` of a
  packet command the station never runs, and why.
- `operatorSteps`: `{ cmd, args }`, a command whose JSON output's
  `operatorSteps` list becomes the PR's operator checklist (step 6).
- `rules`: a Markdown file of rules added to the session's prompt after the
  generic ones, for what a session in this repository must or must not do.
  It must exist when named. Only `zymase build`'s session gets it.

A change to `.factory/config.json` or its rules file always escalates.

## Factory runs

`pnpm exec zymase build <issue>` works one GitHub issue, written with the factory issue
template, to exactly one terminal state: `PR_READY`, `NO_OP`, `ESCALATE` or
`RETRYABLE_FAILURE`.

The station works on the repository it runs in (the nearest directory above
the current one holding `.git`, and its name from `gh repo view`), with the
station config above.

Every run starts with `zymase doctor`'s checks (`doctorChecks()` in
`lib/doctor.mjs`; see "Installing"), all of them, the sandbox start
included. When any fails, `zymase build` writes each failed check to stderr
as `zymase build: <name>: <detail>` with what to do, writes nothing to
stdout, and exits 1 before any worktree, run directory, file written in the
repository or write to GitHub (doctor's own checks only read: `gh auth
status` and `gh repo view`). Step 2's sandbox start still runs, and a
machine that cannot sandbox there still ends the run as `RETRYABLE_FAILURE`.

The station also detects the repository's package manager
(`detectPackageManager()` in `lib/package-manager.mjs`) from the root
`package.json`'s `packageManager` field (the name before `@`) and which of
`pnpm-lock.yaml`, `package-lock.json` and `yarn.lock` is at the root: the
field alone, a single lockfile alone, or the field with that manager's
lockfile. Every command, file and directory below that names pnpm comes from
the manager's entry in `PACKAGE_MANAGERS` there, and pnpm is the only entry.
When the field and the lockfile name different managers, when there is more
than one lockfile, when there is neither, or when the manager has no entry,
`zymase build` exits 1 with a message naming what it found (doctor's
"package manager" check), before any worktree or session.

1. It reads the issue and its comments. A closed issue, or one whose "Blocked
   by" names an open issue, is `NO_OP`. An empty required section, a section
   that appears twice (outside code fences; a reader and the station could act
   on different copies), a Scope that names no path in backticks, or a Scope
   glob that begins with `*` (it matches a file in every directory) is
   `ESCALATE`. No session runs.

   The run belongs to the issue's bundle (see "Writing task packets"), found
   locally: the bundle ID in the marker of a draft in `.factory/packets/` for
   issue `n`, else the bundle that grew from or holds the issue. An issue
   with none, such as one written by hand, is not an error: once the run
   gets past step 1 the station mints a bundle for it, whose idea is the
   issue (`{ "issue": n }`). The bundle's record lists the run directory in
   `runs`.
2. It makes a worktree, `.claude/worktrees/factory-<n>-<id8>`, on a new
   `factory/<n>-<id8>-<slug>` branch from `origin/main`, and installs
   dependencies. `<id8>` is the first 8 hex characters of the bundle ID; the
   bundle's record lists the branch in `branches` and the worktree in
   `worktrees`. The `factory/` prefix is the station's alone, so it never touches a branch
   you made, even one checked out in a station worktree. An earlier run's worktree (`.claude/worktrees/factory-<n>` or
   `factory-<n>-…`, so one from before the names carried the ID is found
   too), or a local `factory/<n>-…` branch for
   the same issue number (or the `factory/` branch checked out in such a
   worktree), stops the run with exit 1 and a message naming them.
   `--force` removes them first: the worktree with `git worktree remove
   --force` (discarding any uncommitted work in it) and each branch with `git
   branch -D`, and notes the earlier run's open PRs. It does this only on a
   real run that gets past step 1, and leaves earlier records in
   `.factory/runs/` in place.
   It then starts the sandbox its checks run in (step 4), from
   `@anthropic-ai/sandbox-runtime` (`srt`), the sandbox Claude Code's own
   Bash tool is built on. A machine that cannot sandbox ends the run as
   `RETRYABLE_FAILURE` before any session; the station never runs a check
   outside the sandbox.
3. One headless Claude Code session works there with `CLAUDE.md`, the station's
   rules (reproduce first, stay in scope, never loosen tests, stopping without
   a change is a good outcome), the config's rules file, and a fixed tool list.
   It can:
   - read the worktree and the run's images directory
     (`.factory/runs/<run>/images`);
   - edit and write files inside the worktree only;
   - delete and rename tracked files (`git rm`, `git mv`) and commit;
   - run the package scripts (`pnpm run`, `pnpm --filter <package> run`),
     `vitest` and `tsc` through `pnpm exec`, and `pnpm add`, `install` and
     `remove` (pnpm's entry; `sessionAllowedTools()` in `lib/factory.mjs`
     builds the list from it).

   It cannot:
   - push, call `gh`, or run `npx`, `pnpm dlx` or any other binary through
     `pnpm exec`;
   - remove untracked files;
   - edit, delete or move files in the worktree's `.claude/`;
   - read a `.env` file, the config's `denyRead` paths, or the operator's
     credentials under the home directory (`HOME_CREDENTIALS` in
     `lib/factory.mjs`: SSH and GPG keys, the gh, wrangler, npm, cloud and
     container logins, git's stored credentials (`.git-credentials`,
     `.config/git/credentials`) and `.netrc`, and Claude Code's own).

   The settings the station passes to the session (`--settings`) turn its
   Bash sandbox on with no command exempt and no way to run one outside it.
   The sandbox lets the session reach the npm registry, write to the package
   manager's store and cache (pnpm's, from `pnpm store path` and `pnpm config
   get cache-dir`, so `pnpm add` works), and listen on local ports for test
   servers. The same settings turn off hooks and project MCP servers.
   `pnpm run` and `Edit` still let the session run arbitrary code inside that
   sandbox, which is why the station decides the state from the facts it
   checks itself (step 5) and does not trust the claim.

   The session starts with only `PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`,
   `TERM`, `TMPDIR`, the locale variables (`LANG`, `LC_*`) and the `XDG_*`
   variables, so nothing it runs sees the operator's tokens (`GH_TOKEN`, cloud
   API tokens, …) or any `ANTHROPIC_*` or `CLAUDE_*` variable. It logs in with
   your stored Claude Code login (`claude`, then `/login`), not an
   `ANTHROPIC_API_KEY` in the environment. The station itself keeps its full
   environment for `git` and `gh`.

   When the fix changes behaviour a spec records, the session updates the spec
   and the tests that check that behaviour with the code, and the PR's
   reviewer reads them together. A turn that runs past two hours is stopped.
   It ends with a structured claim: state, summary, reproduction before and
   after, checks run, and what it is unsure of.

   Before the session starts, the station downloads the images in the issue's
   body and comments (markdown `![alt](url)` and HTML `<img>`) into the run
   directory, with your `gh` token, lists the files and where each came from
   at the end of the prompt, and passes the directory with `--add-dir`; the
   session opens them with `Read`. Only `https` images on GitHub's hosts
   (`github.com/user-attachments/…` and `*.githubusercontent.com`) are fetched,
   outside code fences, at most 10 per issue and 10 MB each; a failed download
   only warns, and the prompt says which images could not be fetched. The
   prompt carries the issue body's text, not the comments'.
4. On a `PR_READY` claim the station runs `lint`, `typecheck`, `test` and the
   config's `checks` itself, then the packet's commands: each `pnpm` command
   in backticks under Reproduction and Validation that runs the `test`,
   `test:*`, `lint`, `typecheck` or `typecheck:*` script or a script one of
   the config's `checks` runs (at the root or under `--filter <package>`) or
   `tsc`, or `vitest` or `jest` when the root `package.json` depends on it,
   written as plain words, with no quotes, pipes, variables, `<placeholders>`
   or ellipsis (`…`, `...`). It leaves out the config's `skipCommands`, a
   repeat of its own checks and anything else, and lists them in the evidence.

   Each of these runs code the session wrote, so each runs in the sandbox
   started in step 2:
   - no network but local ports;
   - `lint` and the `readOnly` checks write nothing but the run's scratch
     directory, so they can only report;
   - `typecheck`, `test` and the packet's commands may also write build
     output in the worktree, but not its `.claude/` or `.git`, and a check
     that leaves a tracked or untracked file changed fails;
   - none writes to pnpm's store or cache, which only the install writes to;
   - no reads of `HOME_CREDENTIALS` or the main checkout's `.env` files and
     `denyRead` paths;
   - the session's stripped environment, with `TMPDIR` and `XDG_CONFIG_HOME`
     in the run's scratch directory, a new `zymase-<issue>-*` directory in
     the system's temporary directory, outside the checkout, since srt
     always denies writes to `.git/config` and `.git/hooks` beneath the
     station's working directory and a test may `git init` in its `TMPDIR`
     (srt sets the sandboxed `TMPDIR` from the station's
     `CLAUDE_CODE_TMPDIR`, which the station points there; srt also always
     leaves `/tmp/claude` writable);
   - at most 30 minutes per command.

   So does the config's `operatorSteps` command that lists the pending
   operator steps (step 6). The output of a check, with the sandbox's own
   lines for anything it refused, goes to `check-<name>.log` in the run's
   directory. The station sends failures back to the same session
   (`--repairs <n>` rounds, default 1) while the run's budget lasts. Its own
   `git` calls in the worktree run with no hooks and no filesystem monitor.
5. The state is decided from facts, not the claim: `PR_READY` needs commits, a
   clean tree and every check passing. Any change to the following makes it
   `ESCALATE`, for a human to look at, whatever the session claims (or when
   it gives no valid claim), and even when a check also failed:
   - the config's `escalate` paths;
   - `.github/`, any `.claude/` directory, `CLAUDE.md` or `.mcp.json`;
   - the station config, `.factory/config.json`, and its rules file;
   - the lint, type and test configuration (`biome.json`, any `.gitignore`,
     which Biome reads, `vitest*.config.*`, `tsconfig*.json`,
     `playwright*.config.*`, `eslint.config.*`, `.eslintrc*`,
     `jest.config.*`, `.nvmrc`, the package manager's configuration files,
     pnpm's `.npmrc` and `pnpm-workspace.yaml`, and a `package.json`'s
     `eslintConfig` or `jest` field);
   - dependencies: the package manager's lockfile (`pnpm-lock.yaml`), or the
     `dependencies`, `devDependencies`, `peerDependencies`,
     `optionalDependencies` or package manager's own field (`pnpm`) of a
     `package.json`;
   - a `package.json`'s `scripts` or `bin`;
   - the tests themselves: a deleted JavaScript or TypeScript `*.test.*` or
     `*.spec.*` file (`.js`, `.jsx`, `.ts`, `.tsx` and their `.m`/`.c`
     forms), or, in one, an
     added `.skip(`, `.only(`, `.todo(`, `.fixme(` or the like, Jest's
     `xit(`, `xtest(`, `xdescribe(`, `fit(` or `fdescribe(`, or `node:test`'s
     `{ skip: … }`, `{ only: … }` or `{ todo: … }` options;
   - lint: an added `biome-ignore` or `eslint-disable` comment, in any file
     but Markdown, or `@ts-ignore`, `@ts-expect-error` or `@ts-nocheck` in a
     TypeScript file.

   So does a changed file outside the packet's Scope: the paths in backticks
   under Scope, from the repository root, where a path is a file, a directory
   (with or without a trailing `/`) whose files it holds, or a glob with `*`
   and `**`. A span in backticks counts as a path when it has a `/` or a
   known file extension (`.md`, `.mjs`, `.json` and the like), or when it
   names a file or directory in the checkout, such as `lib` or `Makefile`; a
   new root file with no extension is named as `./Makefile`. A renamed file counts at its old path and its new one. A spec or
   a test changed alongside the code does not escalate by itself.
6. The issue, the session's events, each check's output, `evidence.md` and
   `result.json` go to `.factory/runs/<n>-<time>/`, with the issue's images in
   its `images/` and the list of them (URL, source, and the file or why it was
   skipped) in `issue.json`. `issue.json` and `result.json` carry the run's
   `bundle` ID (null only for a run that ended in step 1 with no bundle
   found), and the `images/` directory, when there are images, holds a
   `.zymase-bundle` file with it. With `--post`, a `PR_READY` run, or an `ESCALATE`
   with commits, is pushed and opened as a draft PR with the evidence as its
   description, and the PR's number is added to the bundle's `prs`; any other
   run comments on the issue. The issue gets a `factory:<state>` label
   either way, the state lowercased with `-` for `_` (`factory:pr-ready`,
   `factory:retryable-failure`), and an opened PR gets it too. The evidence ends with the operator
   steps the config's `operatorSteps` command lists as pending, as a
   checklist to do before the merge. Bundles are local: the build writes no
   bundle ID to GitHub (not in the PR's title or body, a comment, the issue's
   body or a label), apart from the `<id8>` in the branch's name.
   With `--force`, a run with a PR to open first closes the earlier run's open
   PRs ("Superseded by a new factory run."), since GitHub opens no second PR
   from the same head, pushes with `--force-with-lease`, opens the new PR,
   comments its URL on each closed PR, and deletes the earlier run's remote
   branches whose names differ from the new branch. A run with no PR to open
   leaves the earlier PRs and remote branches alone.

Without `--post` nothing leaves the machine, and a run with a PR to open prints
one shell command line, with every value quoted, that pushes the branch and
opens the draft PR with the same title `--post` uses. When `--force` found
earlier open PRs or remote branches, the line does what `--post` does with
`--force`, in the same order, joined by `&&`: `gh pr close` for each earlier
PR, `git push --force-with-lease`, `gh pr create`, and `git push origin
--delete` for each earlier remote branch with another name. `--budget <usd>`
caps the run's spend across the session and its repair rounds (default
5): each turn gets what is left, and no repair round starts once it is spent.
`--model` picks the model. `--effort <level>` sets the session's effort level,
one of low, medium, high, xhigh or max; anything else is refused (exit 2), and
without it claude's own default applies. The worktree stays for inspection; `git worktree
remove .claude/worktrees/factory-<n>-<id8>` when done, or rerun the issue with
`--force` after revising its packet. Uses your Claude Code and `gh` logins.

`pnpm exec zymase build --help` prints the overview and the options. The issue
number is the only argument: an unknown option, an extra word
(`pnpm exec zymase build draft 123`), a missing issue or a `--budget` or
`--repairs` that is not a number exits 2 with a message, before anything runs.
So do `pnpm exec zymase` with no subcommand and an unknown subcommand. Packets
are drafted with `pnpm exec zymase draft`, below.

## Writing task packets

`zymase idea`, `draft`, `revise`, `check` and `post` note, draft, revise, check
and post the packets `zymase build` works from.

Work goes through three stages:

- **idea**: something not yet turned into a packet. It is either a GitHub
  issue (one anybody opened) or a local idea file, `.factory/ideas/<key>.md`.
- **draft**: a packet in `.factory/packets/`, made from an idea by `draft`.
- **posted**: the draft written to GitHub by `post`, as an issue labelled
  `factory`. The draft's marker then names that issue, and posting it again
  overwrites it.

A **bundle** is an idea with everything made from it: its packets (one, or
the parts of a split, whether `draft` split it or a later `revise` did), the
issues they are posted as, their build runs and their PRs. It is keyed by its
bundle ID (below); artifacts from before bundle IDs are keyed by their
draft's key, part 1's file name without `.md` (for an issue's draft, the
issue number). The web UI's Bundles screen shows each bundle that is not
merged or archived as a card, or a row of cards, on its board.

Each bundle also has an ID of its own, a UUID, minted when zymase makes the
bundle's first artifact; for a local idea that is `zymase idea` (or the
Bundles screen's "+ New idea" form). The ID links the bundle's artifacts together,
and its record is a file of its own, `.factory/bundles/<id>.json`:

```json
{
  "id": "<uuid>",
  "created": "<ISO time>",
  "idea": { "file": ".factory/ideas/add-a-dark-mode.md" },
  "packets": [], "issues": [], "logs": [], "images": [],
  "runs": [], "branches": [], "worktrees": [], "prs": [],
  "archived": null, "draft": null
}
```

`idea` is what the bundle grew from: `{ "file" }` for a local idea file,
`{ "issue" }` for a GitHub issue, or `{ "description" }` for a description
given on the command line, or `null` when it is none of these (a bundle
made for an idea file with no bundle line, or for a draft with no issue). The lists name the bundle's packets, the issues
they are posted as, the drafting sessions' logs, the issues' images, the build
runs, their branches and worktrees, and the PRs, each once. Each local
artifact also carries the ID, so it can name its bundle: an idea file's last
line is `<!-- zymase-bundle <id> -->`, and whatever reads the idea (its title,
the description `draft` works from, the web UI) leaves that line out; a
draft's marker has `bundle=<id>`, and its session log and images directory
are stamped too (see the draft marker below). Drafting from a GitHub issue or
from a description mints the ID when there is none yet.
`archived` is the ISO time the bundle was archived (marked not planned, by
`zymase archive`), or `null` while it is not; a record without the field reads
as `null`. `draft` is `{ "cost", "ms" }`, the cost (USD) and time of the
bundle's latest draft and every revise since, or `null` when none has been
recorded.
Bundles are local: `.factory/bundles/` is not meant to be committed, and no bundle ID is
written to GitHub. The one thing a bundle sends there is archiving's: it
closes the bundle's issues as not planned. A GitHub issue listed as an idea
gets no ID until it is drafted, built or archived.

`zymase archive <target>` archives a bundle, named by its ID or by an issue
number (`123` or `#123`; an issue with no bundle yet is given one, whose idea
is that issue). It sets the record's `archived` to the time, prints
`archived bundle <id>`, and then closes every issue the bundle names (its
idea's issue and its `issues`) with `gh issue close <n> --reason "not planned"`,
printing `closed #<n> (not planned)` for each; an issue already closed counts
as done. Nothing else goes to GitHub: the bundle's PRs are not closed,
commented on or relabelled, its issues get no comment or label, and no bundle
ID is written. No file, branch or worktree is deleted or moved. The record is
archived before any `gh` call, so when a close fails (the error is printed on
stderr and the command exits 1) the bundle stays archived, and archiving it
again closes the issues still open. `zymase unarchive <target>` sets
`archived` back to `null` and prints `unarchived bundle <id>`; it makes no
`gh` call and does not reopen the issues archiving closed. Both exit 1 with a
message when there is no such bundle (for `unarchive`, an issue whose bundle
has no record), and 2 for a target that is neither a bundle ID nor an issue
number.

Ideas, drafts and runs made before bundle IDs have none, so they have no
record and cannot be archived. `zymase backfill` gives them bundles, once
(`lib/backfill.mjs`). A local idea with no bundle line gets the bundle its
draft or session log already names, else a new one: its line, and a record
whose idea is the file. A draft with no bundle ID in its
marker takes its split's, its idea's (`.factory/ideas/<key>.md`), the one its
session log's stamp names, or its issue's bundle, else a new one whose idea is
its issue (or `null` for a draft with no issue); the ID goes into its
marker, and the record lists the draft, its issue and its session log
(`<key>.jsonl`, stamped as drafting stamps it). A build run with no bundle is
listed in its issue's bundle, minted when there is none; its `result.json` is
left as it is. Branches, worktrees, PRs and images are not looked for, and a
new record's `created` is the time of the backfill. It prints a line for each
artifact, writes nothing to GitHub, and finds nothing to do when run again;
`--dry-run` prints the same lines with "would stamp" and "would list" for
"stamped" and "listed", ends with `zymase backfill: dry run, <n> changes;
nothing written`, and writes nothing.

```sh
pnpm exec zymase idea "add a dark mode"       # write an idea down: .factory/ideas/add-a-dark-mode.md
pnpm exec zymase idea                         # list the ideas, local and on GitHub
                                              # (not local ones whose bundle is archived)
pnpm exec zymase draft 123                    # a packet for issue #123
pnpm exec zymase draft .factory/ideas/add-a-dark-mode.md   # one from an idea file
pnpm exec zymase draft "dead magic links show INVALID_TOKEN"   # one for a new issue
pnpm exec zymase revise 123 "comment"         # revise issue #123's draft with a comment
pnpm exec zymase revise some-idea "comment"   # or a draft with no issue, by its key
                                              # (or its file, .factory/packets/some-idea.md)
pnpm exec zymase check 123                    # or a draft file: lint a packet
pnpm exec zymase post .factory/packets/123.md # write it to its issue, or open a new one
                                              # (every part, after asking, if it is split)
pnpm exec zymase archive 123                  # or a bundle ID: mark it not planned,
                                              # closing its issues as not planned
pnpm exec zymase unarchive 123                # clear the mark; the issues stay closed
pnpm exec zymase backfill --dry-run           # what giving older artifacts bundles would do
pnpm exec zymase backfill                     # do it, once
pnpm exec zymase --help                       # the overview and the subcommands
pnpm exec zymase draft --help                 # one subcommand's arguments and options
```

`-h` or `--help` prints help wherever it appears, and starts nothing. An unknown
option, a missing or extra argument, or a target for `revise` that is not an
issue number, a draft file (ending in `.md`) or a draft's key (lowercase
letters and digits in hyphen-separated words) exits 2 with a message, before
any `gh` call or session.

Every subcommand (`idea`, `draft`, `revise`, `check` and `post`) detects the
repository's package manager as `zymase build` does ("Factory runs"), and exits 1
with a message naming what it found, before any session, file write or `gh`
call, when the `packageManager` field and the lockfile name different managers,
when there is more than one lockfile, when there is neither, when the
manager has no entry in `PACKAGE_MANAGERS`, or when the root `package.json`
is not valid JSON.

`idea` starts no session. Given a description, it writes the text to
`.factory/ideas/<key>.md`, the key being the one a draft from that description
would get (lowercased, other characters than letters and digits made `-`, the
first six words), followed by a blank line and the bundle line
`<!-- zymase-bundle <id> -->`. It mints the bundle's ID, writes its record
`.factory/bundles/<id>.json` with `idea: { "file": ".factory/ideas/<key>.md" }`,
prints the file, the bundle's ID and the next step
(`zymase draft .factory/ideas/<key>.md`), and makes no `gh` call. If that file
exists it exits 1, unless `--force` is given; writing over an idea that has a
bundle line keeps its ID. Ideas are local: `.factory/ideas/` is not meant to
be committed, nor is `.factory/packets/`. zymase's own `.gitignore` lists
`.factory/packets/`, `.factory/ideas/`, `.factory/runs/` and
`.factory/bundles/`, but `zymase init` does not add them to yours: add them
yourself.

With no description, `idea` lists each local idea with its first line and its
stage, leaving out each idea whose bundle record is archived (an idea with no
bundle ID, or whose record is missing, is listed)
(the bundle line is never the first line): `idea` while there is no `.factory/packets/<key>.md`, `draft` while
that draft's marker names no issue, and `posted #<n>` once it does. Then it
lists the repository's open GitHub issues that have no draft, from one
`gh issue list --state open --limit 200` call, each with its number, title and
next step (`zymase draft <n>`). An issue has no draft when there is no
`.factory/packets/<n>.md` and it is not labelled `factory`: `post` labels every
issue it writes, so a `factory` issue was drafted and posted already, perhaps
from another checkout. Closed issues are not listed. When the `gh` call fails,
`idea` warns on stderr, lists the local ideas alone and still exits 0.

`draft` given the path of an existing `.md` file under `.factory/ideas/` drafts
from the file's text, without its bundle line, and files the draft under the file's name, so
`.factory/ideas/<key>.md` is drafted to `.factory/packets/<key>.md` and its
stage is read from that draft. The idea file is kept after drafting and
posting. Any other target is an issue number or a description, as before.

An idea can carry images, such as screenshots or mockups, in
`.factory/ideas/<key>.images/`, next to `<key>.md`: PNG, JPEG, GIF or WebP
files, at most 10 MB each and 10 per idea (helpers that list, add and remove
them, naming added files `image-<n>.<ext>`, are in `lib/packet.mjs`). There is
no `idea` option for them; put the files there yourself. Like the idea, they
are not meant to be committed. Local images are references for the `draft` and `revise`
sessions only: `post` does not upload them to GitHub, so the posted issue and
the `zymase build` session do not see them.

`draft` runs one headless Claude Code session on the current checkout. It may
read the code, the specs and the history and run tests with
`pnpm --filter <package> test`, `pnpm --filter <package> exec vitest`,
`pnpm exec vitest` and `pnpm run test`, and may not edit, commit or call `gh`.
Its `Read`, `Glob` and `Grep` rules reach only the checkout and the issue's
images directory (`.factory/packets/<issue>.images`), and never a `.env` or
`.env.local` file or a `denyRead` path of the station config; the `*.example`
files stay readable. These subcommands work on the checkout they run in and read the
same `.factory/config.json` as `zymase build`; `check` warns about a Scope that
names `.github/`, `.claude/`, `.factory/` or a top-level directory the
config's `escalate` names whole, since a change there always escalates.
Its sessions start with the same reduced environment as `zymase build`'s.
It fills every section, with Why pointing at the code and the spec section,
runs the Reproduction it proposes to see whether it fails, and puts the
decisions it guessed at into a list of questions, each one line put as a
yes/no question or as lettered (or numbered) choices, `(a) …, (b) …`, that
names the answer or option the draft assumes; an answer can be just `yes` or
the letter, plus any comment that qualifies it (`b, but keep the old flag for
one release`). The Suggested fix and Scope
name the e2e tests that check the behaviour the change touches. For each app
or package in Scope it searches the `workspace:*` packages that its
`package.json` lists for the names the change renames or removes, and adds
each package with a match to Scope. Its Non-goals leave operator steps to the
operator after the PR, and never make them a reason to escalate. The draft is
written to `.factory/packets/<issue or slug>.md` for you to edit, and the
reproduction's outcome is printed. At a terminal it then asks the questions
one at a time (Enter keeps the draft's guess) and resumes the same session
with your answers and the draft file as it stands, so edits you make to the
file in the meantime are kept. The session folds the answers into the sections
and asks only questions the answers open; this repeats until none is left, you
skip them all, or five rounds have run. Then it prints the lint. `--no-ask`
prints the questions instead of asking. `--budget <usd>` (default 2, per
round), `--model` and `--effort <level>` work as for `zymase build`; `--force` drafts over an existing
file. For an issue, `draft` downloads the images in its body and comments into
`.factory/packets/<issue>.images/` and the session opens them with `Read`,
with the same limits as `zymase build`'s (GitHub-hosted only, at most 10, 10 MB
each, a failed download only warns). For an idea file, `draft` empties
`.factory/packets/<key>.images/`, copies the images in
`.factory/ideas/<key>.images/` into it (the first 10; one over 10 MB is
skipped with a warning), lists them at the end of the prompt ("The idea holds
n images", with each file), and prints on stderr that it is using them as
references for drafting and that they are not uploaded to GitHub; with no
idea images the directory is removed and the prompt has no note. A draft from
a plain description has no images.

One packet is one pull request, so when an issue holds changes that can each
be merged on its own, the session splits it into one packet per change, all
in one bundle, and
prefers several small packets whenever the changes are independent. It never
writes a packet that covers only the first part of the work: each part has
its own Scope, Reproduction and Validation. Part 1 goes to
`.factory/packets/<issue or slug>.md` and part n to
`.factory/packets/<issue or slug>-<n>.md`, each with `part=<n> of=<total>` in
its marker; a one-packet draft has neither. A part that has to wait for
another names it under Blocked by as `#part-<n>`, and blockers come first.
Elsewhere in its text a part may name any part of the split, later ones
included.
For an existing issue, part 1 replaces the issue's text and the others' Found
by say they were split from it. All the parts share the issue's images and
one list of questions. At a terminal, `draft` prints each part's file and
title and the session's reason for the split, and asks whether to keep it
(Enter keeps it); a no resumes the session to merge the parts into one
packet. With `--no-ask` the split is kept, and
`pnpm exec zymase revise <issue or key> "make this one packet"` merges it later.

A draft's question rounds and `revise` send every part's file as it stands to
the session and write every part back, so a revise can split a draft too, and
its new parts join the same bundle. When an answer has fewer parts than
before, the extra part files are deleted, except one whose marker names an
issue because it was posted: that file is kept, its issue is left as it is,
and a warning names both.

`revise` takes a comment on a draft, `.factory/packets/<key>.md`, named by an
issue number (the draft `.factory/packets/<issue>.md`), by the draft file
itself, or by the draft's key (`<key>`, the file name without `.md`), so a
draft for a new issue, from a description or an idea file, is revised too.
A draft file must be directly in `.factory/packets/` and not a `.body.md`, and
a missing draft exits 1 naming it. A later part of a split (`<key>-<n>.md`)
exits 1 too: revise its first part, `<key>`, which carries the session log.
It resumes the draft's drafting session (the last one in the draft's session
log, `.factory/packets/<key>.jsonl`) with the comment and the draft file as
it stands, so hand edits to the file are kept, and writes the revised draft
back. Any questions the comment opens are asked as in `draft`'s rounds, then
it prints the lint. When the draft's images directory,
`.factory/packets/<key>.images/`, holds images, `revise` lets the session
read it and lists every image file there at the end of its prompt, asking the
session to open any it has not seen, so images added to the directory after
drafting reach it too. An issue's images there are the ones `draft`
downloaded; `revise` does not download them again. As with an idea's,
images added to a draft by hand are references for its sessions only and are
not uploaded by `post`.
`--budget`, `--model`, `--effort` and `--no-ask` work as for `draft`.
A draft whose session cannot be resumed is drafted again with
`pnpm exec zymase draft <issue> --force`, or for a draft with no issue
`pnpm exec zymase draft --force` on its idea file or description.

`check` and `post` name empty required sections, which make the station
escalate, and warn about sections a session cannot act on alone: a Why with
no file, a Scope with no path in backticks (which the station escalates
without a session), a Reproduction or Validation with no command in
backticks, Non-goals of "none", No-op rules with no condition. `check` also
warns when the repository has no factory issue template,
`.github/ISSUE_TEMPLATE/factory.yml` (`zymase init` writes it), or when the
template's sections differ from the packet's: a section missing, extra or out
of order, or required when it should be optional or the reverse, each named
(`zymase init --force` rewrites it). Neither warning changes `check`'s exit
code. `post` refuses
a packet with an empty required section, then replaces the issue's title and body
(GitHub keeps the earlier text in the edit history) or opens a new issue, and
labels it `factory`. When it opens an issue, it writes the issue's number into
the draft's marker, so posting the same draft again updates that issue.
Every issue `post` opens or updates, each part of a split included, ends with
a "Drafted with zymase" footer saying a Claude Code session drafted it (added
once, and only to the posted body, never to the draft file).

Given any part of a split, `post` reads and lints every part first. If any
part has an empty required section, it names each such part and section and
posts nothing. Otherwise it lists the issue each part will update or open and
asks before posting (Enter answers no). `--yes` skips the question, and is
required when stdin or stdout is not a terminal. It posts the parts in order:
each part with an issue in its marker updates that issue, and each part
without one opens a new issue, every one labelled `factory`, so posting a
split again updates its issues rather than opening more. Every `#part-<n>`
is replaced by that part's issue number, so `zymase build`'s Blocked-by check sees real issues. A part that
names a later part is edited again once every part is posted, so that
reference is filled in too. A part whose issue number `post` cannot read is
named in a warning, its draft is left with no issue, and `post` exits 1. A draft that is not split is posted
without a question.

`--parts <list>` (such as `--parts 1,3`) posts only those parts of a split and
leaves the others as drafts. `post` still reads every part, but lints, lists
and posts only the chosen ones, so a part left as a draft may have empty
required sections; the question becomes `post <k> issues?`, k being the
number of chosen parts. A number outside the split, or `--parts` on a draft
that is not split, prints an error, posts nothing and exits 1. A chosen part
blocked by a part that is neither chosen nor posted is still posted, after a
`! part 2 is blocked by part 1, which stays a draft` line, and its
`#part-1` stays in its issue until part 1 is posted; that does not make the
exit status 1. Parts posted earlier fill in their `#part-<n>` references, and
posting a part edits again every posted part, from this run or an earlier
one, whose draft names it. The web app's post jobs take the same list as a
`parts` option.

A draft file is the issue body under a
`<!-- factory-packet bundle=<uuid> issue=<n> part=<n> of=<total> -->` marker
(`bundle=` first, the bundle's ID in lowercase hex, 8-4-4-4-12; `issue=` when
it belongs to an issue; `part=` and `of=` when it is one part of a split) and
a `# Title` line. A marker without `bundle=`, from a draft made before drafts
carried one, reads as having no ID.

Every draft's artifacts carry its bundle's ID and are listed in its record:

- `draft` and `revise` choose the ID from the first source that has one: the
  draft's part 1 as it is on disk (so `revise` and `draft --force` keep the
  ID of the draft they write over), the idea file's bundle line, the bundle
  that grew from the issue or lists it among its `issues` (for an issue
  posted as a part of another bundle), and otherwise a new ID, whose record
  has `idea: { "issue": <n> }`, `{ "description": "…" }` for a `draft`
  from a description, or `null` (an idea file with no bundle line, or a
  revise or post of a draft with no issue). A draft made
  before this change gets an ID the next time it is written.
- Every part of the draft gets the same `bundle=`, parts that a `revise`
  adds included, and each part's file is added to `packets`; a part file
  that a revise deletes is taken out again.
- The drafting session log, `.factory/packets/<key>.jsonl`, starts with the
  line `{"type":"zymase_bundle","bundle":"<id>"}`, written once (a session
  resumed from the log skips it), and is added to `logs`.
- A draft's images directory, `.factory/packets/<key>.images/` (an issue's
  downloaded images, or an idea's copied ones), holds a `.zymase-bundle` file
  with the ID, and is added to `images`.
- `post` first gives a draft with no ID one (from the same sources), written
  into its marker, adds each part's file to `packets` and each issue it opens
  or updates to `issues`. The marker is not part of the posted body: posted
  issues carry no bundle ID in their body, title, labels or comments.

## Web UI

`pnpm exec zymase ui [--port <n>]` serves a local web app for running several
drafts, revisions and builds at once from one place. It starts
`draft`, `revise`, `check`, `post` and `build` as jobs in its own process
(`lib/ui-jobs.mjs`), with the same arguments, options, output and exit codes
as at the terminal, streams each job's output and its Claude Code session, and
asks draft's and revise's questions in a form instead of at a terminal.

```sh
pnpm exec zymase ui              # http://127.0.0.1:4747/
pnpm exec zymase ui --port 5000  # another port
```

It listens on `127.0.0.1` only, on port 4747 by default or a free port when
that one is taken, and prints the URL to open. The jobs run `claude` and `gh`
with your logins. The API has no auth: the server listening on 127.0.0.1
only is what keeps other machines out, and a request whose `Host` is not
`127.0.0.1:<port>` or `localhost:<port>` gets 403, against DNS rebinding.
Stopping the server (Ctrl-C)
ends its jobs; the job list is kept in memory only, while drafts and runs stay
on disk as usual.

`--watch` is for running zymase from a checkout of zymase while it works on
itself: after a `git pull` (or any move of the checkout's HEAD) it runs
`pnpm install --frozen-lockfile` if `package.json` or `pnpm-lock.yaml`
changed, builds the web app aside (`ui/dist.<commit>/`), and restarts the
server into the new code on the same port (`lib/ui-watch.mjs`).
The restart waits until no job is running or waiting; the top bar names the
commit it is waiting to start. Open pages reload by themselves, unless a
draft has unsaved edits, when they offer a Reload button instead. A restart
empties the job list. A failed install or build keeps the running server.

```sh
pnpm exec zymase ui --watch      # restart on each pull of the zymase checkout
```

The screens. Each has its own address (`#/bundles` for the list,
`#/merged` for the Merged list, `#/archived` for the Archived list,
`#/bundle/<id>` for one bundle's view,
`#/job/<id>`), so a reload keeps the
screen, Back and Forward move between screens, and a job or a bundle can be
linked to. A bundle's address carries its bundle ID, or its key when it has
none. A bundle was once opened under the list, so the older
`#/bundles/<id>`, `#/bundles/<key>` and `#/bundles/<issue>` links open its
view. The Bundles screen was called Work: its old `#/work` link opens the
list and `#/work/<key>` the bundle's view. With no address the app opens a
job that is waiting for you, if there is one, and Bundles otherwise.

- **Jobs** (the top bar's dropdown): a bar across the top of the page holds
  `zymase`, the Bundles link, the **Jobs** button, and "Notify me when a job
  waits or ends" while the browser has not been asked; the `--watch` update
  notice and any error show on lines under it. There is no side column: the
  screen under the bar takes the page's full width. The Jobs button reads
  `Jobs`, adds `(2 waiting)` when jobs wait for an answer and what the jobs
  cost (`· $1.50`) when they cost anything, and turns amber while any job
  waits. Clicking it opens the job list under it: jobs waiting for an answer
  first and highlighted,
  then running ones, then finished ones, each with its command, target, state
  and time (`running 3m`, or `exit 0 · took 5m · 2m ago`); a build also shows
  its terminal state, any job with a cost shows it, and a job that failed
  (a non-zero exit, or a build at `ESCALATE` or `RETRYABLE_FAILURE`, but not
  a job you stopped) has a red edge; the open job is
  highlighted, and an empty list says "No jobs yet.". "Clear finished", there
  when any job has ended, removes the ended jobs from the list (`DELETE
  /api/jobs`). The list scrolls when it is longer than the window, and closes
  when you choose a job (which opens it), press Escape, or click outside it.
  The page title names the screen and the
  repository, `<screen> | zymase @ <owner/name>` (`Bundles`, `Merged`, `Archived`, a
  bundle's title, or a job's command and target such as `build 12`), with the
  checkout directory's name in place of GitHub's `owner/name` when gh cannot
  find the repository, and the count of jobs waiting for you in front when
  there are any: `(2) Bundles | zymase @ rjwebb/bobnet`. The server gives the
  page the name as `repo` in the `server` event of `GET /api/server/events`;
  "Notify me when a job waits or ends" asks the browser for notifications,
  after which a job that starts waiting or ends while the tab is in the
  background shows one, and clicking it opens the job.
- **Job view**: a "Steps | Raw log" toggle under the header picks how the
  job's events show. **Steps**, the default, lists everything the job does in
  plain words, each with its time since the job started (`+1m`): each tool
  call (`Read lib/packet.mjs`, `Edited …`, `Wrote …`,
  `Searched "SECTION_ORDER" in lib`, `Listed **/*.mjs`, `Ran pnpm test`,
  paths relative to the session's checkout), which opens to its input and
  result and shows `…` until its result arrives, `Thinking` for the session's
  thinking, its prose, the command's own lines, each session turn's cost
  (`Session turn ended: $0.42`) and the exit (`Exited with 0`). A `check` or
  `post` job runs no session, so its steps are its lines and its exit. While
  the job runs, its newest step is marked live. **Raw log** shows the events
  as before: the session's text as prose, each tool call as one line as the
  terminal prints it (`Bash pnpm test`), which opens to its input and result,
  the command's own lines, each session turn's cost, and the exit code. The
  times come from `at` on each event of `GET /api/jobs/:id/events`. The
  header stays at the top. It shows a
  breadcrumb, `Bundles › <bundle title> › part 4` (the part is `#12` for a
  bundle of one part, and left out for `draft` and `revise`, which name the
  whole bundle; while the bundles load, or when none is found, the bundle is
  the job's ref); the job's name, the verb and its part (`Check part 4`,
  `Build #12`, `Draft <bundle title>`, or the target's file name or issue
  when no bundle is found); one muted line saying what this kind of job does
  and what it changes (`check` "Lints the draft against this checkout; it
  changes no files and doesn't edit the issue."); a status chip with the
  state and the time (`running 3m`, `waiting for you`,
  `exit 0 · took 5m · 2m ago`, `stopped · …`, a build's terminal state
  after it), kept current while the job runs, with the date and time it
  started in its title; the cost so far; and the model, the job's `--model`
  or else the one its session's `system`/`init` event reports ("default
  model" until then, or for a job that runs no session). The command line
  itself is behind "Copy command". Either view scrolls under the header,
  following new output while you are at the bottom, as a terminal or a chat
  does; opening a job starts at its latest output. Scrolling up stops it
  following, and a "Jump to latest" button with the count of new items since
  then (each line, prose block, tool call, cost or question counting as one)
  takes you back down and resumes it; while a question is waiting the button
  says so. Under the header: "Stop…" (a second click confirms) stops a running
  or waiting job (`POST /api/jobs/:id/stop`): its running session or check is
  killed, a question it waits on is dropped, and it ends with exit code 130,
  as for Ctrl-C; a stopped build writes no run record and leaves its worktree
  and branch, for `--force` to clear. "Run again" starts the same command with
  the same options once a job has ended, staying on this job's page while the
  new one appears in the Jobs list; "Copy command" copies the command
  line that runs it at a terminal (`pnpm exec zymase build 12 --post`); "Open
  its bundle" opens its bundle's view (`#/bundle/<ref>`).
- **Questions**: a waiting question is shown at the bottom of the log, after
  the newest output, with the first field focused; the same form shows in
  Steps and in Raw log, and an answered one stays where it was asked in
  either. One field per question,
  numbered `i/n`. An empty field keeps
  the draft's guess, as Enter does; "Keep the rest" sends the answers up to the
  first empty field and keeps the guesses after it, as Ctrl-D does; Cmd-Enter
  or Ctrl-Enter in any field submits. A yes-or-no
  question (keep a split, or post every part of one) has yes and no buttons
  with the default picked out and focused. `--no-ask` (the "ask the questions here" box) prints
  the questions instead, as at the terminal.
- **Answer drawer**: on the Bundles board, a waiting job's questions open in
  a drawer fixed to the right edge, over the board, which stays where it was
  underneath; the address does not change. Its header names the job (its
  command and part, "Check part 3", when it is a check, post or build of one
  part of a bundle with two or more parts, else its command and the bundle's
  title, as for every draft and revise), the bundle, the card's place
  (part and issue), how long it has been waiting (`waitingSince`) and its
  cost so far. Each question has a text box and, when it offers choices, a
  button per choice: lettered `(a) …, (b) …` or numbered `1. …, 2. …`
  choices, else yes and no for a question ending "(the draft assumes yes)"
  or "(… no)" ("(the draft assumes (a))" is not a choice). A choice's button
  puts its label at the start of the text box, in place of a label already
  there, and keeps any comment after it (`a, but keep the flag` becomes
  `b, but keep the flag`), so the box stays free text. A yes-or-no question
  (keep a split, post every part) has Yes and No, the default picked out and
  focused, and either one answers at once. "What Claude has done so far",
  collapsed at first, lists the job's last 10 prose and tool steps from its
  event stream. "Send answers and continue" sends the answers (an empty box
  keeps the draft's guess, Cmd-Enter or Ctrl-Enter sends), closes the drawer
  and refreshes the job list, so the card's amber border goes at once;
  "Later" (or Escape) closes it and the job keeps waiting; "Stop job" asks
  for a second click ("Stop it", or "Stop it (the worktree stays)" for a
  build, / "Keep it running") before it stops the job
  and closes. An error shows in the drawer, which stays open.
- **Bundles**: a board of the bundles, each joining an idea to its draft,
  its runs and its PRs. A bundle with an ID (from `GET /api/bundles`) is keyed by it
  and holds the artifacts its record lists and every draft, run and local
  idea whose stamp names it (and the runs of its parts' issues); a record
  with nothing else here still shows as a bundle, unless it was made for an
  issue that another bundle's draft was posted as (a duplicate, left out). A PR joins it when the
  record lists its number or its branch, or its branch is
  `factory/<n>-<id8>-…`; bundle IDs are not read from GitHub. Artifacts with
  no ID, from before bundle IDs, are grouped as before:
  each draft in `.factory/packets/` (a split's parts grouped under its
  first part's key), with the local idea `.factory/ideas/<key>.md` it was
  drafted from or, for `<n>.md`, issue #n; each local idea with no draft; each
  open GitHub issue with no draft (if `gh` fails, its error is shown and the
  rest still listed); each run whose issue has no draft here, keyed by the
  issue; and each run with no issue, keyed by its directory. The page header
  has "Bundles" and "n waiting on you" (the jobs waiting for answers, when
  there are any; clicking it opens the answer drawer on the job that has
  waited longest), then "+ New idea", "Refresh from GitHub", "Merged" (a
  link to the Merged screen) and "Archived" (a link to the Archived
  screen). "+ New idea" opens a form in
  a modal over the board (focus moves into it; Esc or Cancel closes it)
  which adds a local idea to `.factory/ideas/`, as `zymase idea "..."` does.
  It asks "What should change?", with a hint to write it as you would tell a
  colleague: what is wrong or missing, and why it matters. Images picked in
  its file input (PNG, JPEG, GIF or WebP) are uploaded to the idea's
  `.factory/ideas/<key>.images/` once it is written; if they are refused,
  the idea stays written and the form stays open and says why. A "Start
  drafting right away" checkbox, off each time the form opens, chooses the
  button: off, "Add idea", with a line saying the card waits in Ideas and
  nothing runs until you draft it; on, "Add and draft", with a line saying
  the card goes straight to Drafting, that a draft is a Claude session that
  usually takes a few minutes, and that it spends up to $2 a round (draft's
  default budget). With it on, a draft of the new idea starts with draft's
  default options once the idea and its images are written; if the draft
  does not start, the board says the idea is written but its draft did not
  start. ⌘↵ (Ctrl-Enter) adds and Esc cancels. The new card appears at the
  top of Ideas (or in Drafting, with its draft) and the board stays open;
  the idea's view does not open.

  The board's columns are the stages a card can be at: Ideas, Drafting,
  Ready to Review, Ready to Build, Building and Ready to Merge
  (`ui/src/board.mjs`). A part whose PR is merged has no card; else it is in
  Building while a build of its issue is running or waiting; else in Ready
  to Merge while its PR is open, whatever state its run ended in; else in
  Building once it has a run (its PR closed, or none known); else in Ready to Build once
  it has an issue; else in Drafting while a draft or revise job of its
  bundle is running or waiting, and in Ready to Review otherwise. A bundle
  with no part posted is one card: in Drafting while a draft or revise job
  for it is running or waiting; otherwise in Ideas while it has no draft,
  and in Ready to Review once it has one. A bundle of two or more parts with any
  part posted gets its own row (a swimlane) across the columns, with a card
  per part not merged in its part's column, so a part left unposted sits in
  Ready to Review in that row (in Drafting while its bundle is being drafted
  or revised); a draft or revise never moves a posted part; a merged part of a partly merged split has no card,
  and its row's header still counts it in "n merged". A bundle whose every
  part is merged (its stage `merged`) leaves the board, row or card, and is
  listed on the Merged screen instead. Every other bundle (one not posted, or of one part) is a card in a
  shared top row, in its part's column. Archived bundles are not on the
  board: they are listed on the Archived screen (and their view and a job's
  "Open its bundle" still open them), and
  there are no stage chips. A row's header has the bundle's title,
  "n parts · n merged · $cost" (the cost is the sum of its parts' latest
  build runs' costs; earlier runs and draft and revise jobs are not
  counted), a "waiting on you" tag while any job whose bundle it is waits
  for answers, an Open link to the bundle's view, and a toggle that
  collapses the row; rows start expanded, and which are collapsed is kept
  for the tab. A card shows its title and, once posted, its `#n`; a card
  for a split with nothing posted also shows how many parts it has ("2
  parts"). A job
  belongs to a card when its target names the card's part (its issue number
  or its draft's path or file), and, on a card of the top row, when its
  bundle is the card's; a card with a job waiting for answers has an amber
  border and, beside it, "Answer n questions" (a yes-or-no question counts
  as one), which opens the answer drawer rather than selecting the card. A draft or revise names a whole bundle, not one part, so in a
  bundle's row a waiting one marks only the row's header, while on a card of
  the top row it marks the card. A part whose Blocked by (`blockedBy` on
  `GET /api/packets`) names an issue that is still open (one in the
  server's copy of the open issues) shows "blocked by #n" and looks locked:
  a dashed border, greyed.

  The board always has a side panel on its right, so its width does not
  change as cards are selected. With no card selected the panel shows only
  "Select a card to see its summary." Clicking a card selects it and the
  panel shows its summary: where it is ("idea",
  "draft", "draft · 2 parts" for a split with nothing posted, or for
  instance "part 3 of 4 · posted as #90"); what is
  happening (its running or waiting job, else its latest run's state,
  reasons, cost and PR, else its PR); its next step as a button ("Draft…"
  on an idea, "Post…" on a one-part draft or on one part of a split in
  Ready to Review (posting that part alone), "Review…" (a link to the
  bundle's view, where a finished split is reviewed) on a split none of whose parts is
  posted, "Build…" on a part in
  Ready to Build or one whose run ended with no merged PR, and on a card in
  Ready to Merge as a rebuild, none while its
  build runs), or "Answer n questions", opening the answer drawer over the
  board, while a job waits; and its jobs, each linking to its view. A card
  in Drafting has no next-step button except "Answer n questions" while its
  draft or revise waits (a top-row card only: a draft or revise belongs to
  the whole bundle, so a part's card in a bundle's row never shows one): an
  idea being drafted shows "idea · drafting", and a written draft being
  drafted again or revised shows "draft" ("draft · n parts" for a split,
  "part 3 of 4 · draft" for a part in a row). Its status link ("… is waiting for
  you") and its job list still open the job screen. A
  blocked part's panel says "blocked by #n (still open)". The panel's
  Close, or clicking the selected card again, clears the selection and
  brings back the prompt.

  The step button opens a confirm dialog before anything runs. It says what
  the step will do (draft reads the idea and the repository, writes a task
  packet or a split to `.factory/packets/` and may ask questions; post
  writes the draft to its issue or opens a new issue labelled factory,
  which others with access see; build works in a separate worktree, runs
  the checks and opens a draft PR, or comments on the issue when post is
  off) and roughly how long it takes and what it costs: the median time
  taken and median cost of the 10 most recent jobs of the same command in
  the job list that ended well (exit 0, not stopped), with how many runs
  that is, or "No earlier <command> runs to go by" when there are none;
  where the step has a budget, it adds "Up to $<budget>". It offers the
  step's options as the bundle view's forms do (build's force only after
  an earlier run or when one left a worktree or branch); a part's post
  posts that part alone, so it does not offer "post every part of a split
  without asking". Its buttons are Start, which starts the
  job and closes it (a failed start shows the error and keeps it open), and
  "Cancel, put it back"; Escape closes it too, and focus returns to the
  button. A blocked part's button stays enabled, and its dialog refuses to
  build: it says the part is "blocked by #n, which isn't merged yet, so
  build would stop without doing anything" (the first open issue its
  Blocked by names) and offers "Build #n instead" in place of Start, which
  shows the build of #n, through its card when #n is on the board, so a
  blocker blocked in turn by an open issue is refused in turn, with its own
  "Build #m instead".

  A card can also be dragged to the next column to start that column's
  step, within its own row (the top row or its swimlane): an idea dropped on
  Drafting drafts it, and a posted part dropped from Ready to Build on
  Building builds that one part's issue (a drag never builds a whole
  bundle). While a card is dragged, only the cell it may be dropped on is
  highlighted; every other move is refused and the card snaps back, a
  Ready to Review card dropped anywhere and a card already in Building
  dropped on Building included (only the side panel's "Build…" rebuilds
  it). Nothing can be dropped on Ready to Merge, and a Ready to Merge card
  dropped anywhere snaps back. A drop opens the same confirm dialog before anything runs, and moves
  nothing itself: "Cancel, put it back" leaves the card where it was, and
  once the job starts the card moves with the board's next reload. A
  blocked part dropped on Building gets the dialog's refusal ("blocked by
  #n, which isn't merged yet") and stays in Ready to Build, with "Build #n instead"
  on offer. Dragging is by mouse only; the side panel's button is the
  keyboard path.

  A part's PR is the newest one (highest number)
  from its run's branch; else, in a bundle with an ID, one the ID joins (the
  part's issue's first, and any for a bundle of one part); else the newest
  from a `factory/<issue>-` branch,
  so a PR from a run in another checkout still shows; a part with a run and
  no PR found keeps a link to a search for the run branch's PRs. A bundle
  was updated at the latest of its local idea's and
  drafts' modified times, its runs' finished times, and the times GitHub says
  its idea's issue, its parts' issues and its parts' PRs were last updated,
  or at no known time when none is known. The rows, and the top row's cards
  in each column, are in order of that time, newest first,
  those with no time last, so a bundle whose issue or PR just changed on
  GitHub moves to the top. A bundle's created time is its record's `created`, or for a bundle
  with no record (or a record with no `created`) the oldest of its local
  times (its idea's and drafts' modified times and its runs' finished
  times; GitHub's times count only toward its updated time). Times are shown in the browser's locale (`toLocaleString`). The issues
  and PRs come from the server's copy of the GitHub lists (below; `GET
  /api/prs` for the PRs), and the screen reloads when that copy changes and
  each time a job starts waiting or ends, keeping an open bundle's editors
  as they are; "Refresh from GitHub" fetches the copy again. Its stage is
  `idea` with no
  draft, `merged` once every part has a merged PR, `built` once a part has a
  run, `draft` while a part has no issue, else `posted` (every part is posted
  and none has a run); and `archived`, over every other stage (`merged`
  included), while the bundle's record has `archived` set. If `gh` fails to list the PRs, its error is shown and the PRs it last
  listed are kept, so a bundle stays `merged` (none is, if none were ever
  listed). A row's Open link, and the bundle's title in a card's panel, open the bundle's view at
  `#/bundle/<id>` (`#/bundle/<key>` for a bundle with no ID; a job's "Open
  its bundle" opens the same view, finding the bundle by ID, key, draft file
  or issue number, whatever its stage). The view shows just that bundle: its
  idea's title and stage, a link back to Bundles, "Refresh from GitHub",
  `created <date time>` and `updated <date time>` (each left out when it is
  not known), its
  bundle ID, the idea's text (or its issue's title and link), and each part
  (except while it is under review, below) in a box that opens from its line (title, part n of m, issue, lint, run
  with its finished time, and PR), closed at first; an open part's file path
  is followed by when the draft was last modified. An open part shows its actions, then its draft
  rendered as Markdown (`ui/src/Markdown.jsx`, which makes no raw HTML).
  A split that is not archived and none of whose parts is posted shows for
  review instead (`reviewing()` in `ui/src/review.mjs`): its heading says
  "Draft ready · n parts", with the draft's time and cost ("took 4m · $1.20")
  when its record has them; it says nothing is on GitHub yet; and it lists
  the parts, each with a checkbox (all ticked at first) and its Scope's size
  and first paths ("4 paths · lib/a.mjs, lib/b.mjs +2"). Clicking a part shows
  it beside the list, with its actions but no "Post…". "Post n issues" saves
  any unsaved edits, starts one `post` job (with yes, and `parts` naming the
  ticked parts unless every part is ticked) and goes back to the board; a
  ticked part blocked by a part that stays a draft is warned about ("Part 2 is
  blocked by part 1, which stays a draft") but still posted. "Keep as draft"
  goes back to the board.
  "Edit…" opens the draft's text in a dialog: Save writes it to its file,
  Revert drops the edits, and Close keeps them unsaved, marked on the part's
  line, with a Save beside "Edit…". A local idea's text has "Edit…" too,
  with the same dialog: Save writes it with `PUT /api/ideas/:file`, keeping
  its file name (even when its first line changes, so its draft and bundle
  stay linked) and its bundle line, and the view reloads with the new title
  and text; Close keeps the edits unsaved, with an "unsaved" badge and a Save
  beside "Edit…". "Draft…" and "Draft again…" act on the idea's file, so
  while the idea has unsaved edits they save them first ("Save and draft"),
  and start no job when the save fails. Saving an idea starts no draft. An
  archived bundle's idea is read-only, with no "Edit…". The bundle has the actions for the stage, each with the
  options `zymase <subcommand>` takes (model, effort, budget and repairs under an
  "Options" that opens, with the CLI's defaults). The model is picked from a
  dropdown of the claude CLI's aliases (default model, fable, opus, sonnet,
  haiku); "default model" sends no `--model`, and `--model` at the terminal
  still takes a full model name. The effort is picked from a dropdown of the
  claude CLI's effort levels (default effort, low, medium, high, xhigh, max);
  "default effort" sends no `--effort`, and the server refuses any other
  level. At `idea`, "Draft…" opens
  draft's options (ask, model, effort, budget) and starts a `draft` job on the idea's
  file or the issue's number; for an open issue with no draft here, "Check"
  and "Build…" also act on the issue's number, so an issue written by hand
  from the Factory task template can be checked and built without a draft. A
  bundle with a draft and an idea to draft from (a local idea or an issue) has
  "Draft again…": the same options, sent with force, and it asks first,
  saying that it overwrites the bundle's drafts in `.factory/packets/`
  (`<key>.md` and any split parts) and, with unsaved edits open, that they
  are lost. With a draft, "Check" starts a `check` job on the part;
  "Revise…" opens a comment box under the part with ask, model, effort and
  budget,
  and starts a `revise` job on the first part's issue number or key; "Post…"
  asks before starting a `post` job, saying whether it writes to the part's
  issue or opens a new one, and on a split with a part already posted offers
  to post every part without asking (yes). Check, Revise and Post act on the file, so with unsaved edits
  they save first ("Save and check"). Leaving the screen, or the page, with
  unsaved edits asks first; and when a job writes a draft that has unsaved
  edits open, the editor says so and offers to load the new text. At `posted`
  and `built`, "Build…" opens the build's options under the part: post
  (ticked: push and open the draft PR), force (when an earlier run of the
  issue left a record, or a worktree or branch `--force` would remove, as a
  run that stopped before writing its `result.json` does), model, effort,
  budget and repairs, with the button saying "Build and open a PR" or "Build locally". Starting a job leaves you where
  you are, even a draft or revise that may ask a question: the action's form
  closes (it stays open, with the error, if the job could not start), and the
  job appears in the Jobs list as soon as the server accepts it,
  when the form closes rather than at the list's next refresh, marked when it
  waits for you.
  A bundle that is not archived, with an ID or an issue as its idea, has
  "Archive (not planned)…", which asks first, saying that the bundle leaves
  the Bundles board and that its issues
  are closed on GitHub as not planned, its PRs left alone; it then archives
  the bundle as `zymase archive` does (`POST /api/bundles/archive`, by ID, or
  by issue for an issue bundle with no ID, which mints it a record) and shows
  any issue it could not close. A bundle with no ID whose idea is a local
  file cannot be archived. An archived bundle's view shows its stage as
  `archived` with the time, and offers none of its actions: no Draft, Draft
  again, Check, Revise, Post or Build, and its drafts are shown read-only.
  "Unarchive" clears `archived`, giving back the stage its parts give it and
  its actions; it does not reopen the issues, and the view says so.
  Images: under a local idea's text, and in each open part with a draft, the
  view shows the idea's or the draft's images as thumbnails (each opens at
  full size), each with Remove, and "Add images" uploads more (PNG, JPEG,
  GIF or WebP, at most 10 MB each and 10 per idea or draft; a refused file is
  shown as an error and adds none of the files picked with it). A later part
  of a split shows its first part's images, which every part shares. Draft
  copies an idea's images beside its draft, and draft and revise show a
  draft's images to their session. Uploaded images are references for draft
  and revise only: they are not uploaded to GitHub, so they do not reach the
  posted issue or the build session, and the screen says so beside every
  upload input. A draft of a GitHub issue (`<n>.md`, `<n>-<m>.md`) takes no
  uploads, as `zymase draft <issue> --force` downloads its images again from
  the issue: its images are shown with no Remove or "Add images", and a line
  saying they come from the issue. An archived bundle's images are shown
  read-only.

- **Merged** (`#/merged`, opened by the "Merged" link in the Bundles
  board's header; the top bar has no Merged link, and its Bundles link is
  active here, as on a bundle's view): every bundle whose parts all have a
  merged PR, its stage `merged`. A split with only some parts merged is not
  listed, and an archived bundle is not either. It is built from the same
  `GET /api/*` data as the board and reloads with it, as jobs wait or end and
  as the server's copy of GitHub changes, and it has the same load errors and
  "Refresh from GitHub". Its heading is "Merged" with the count, under a
  "← Bundles" link back to the board. Then a table with one row per bundle,
  newest first by the bundle's updated time, and the columns Bundle (its
  title, linking to its view), Parts (the number of parts), PRs (each part's
  PR as a `#n` link to it on GitHub), Cost (the sum of its parts' latest
  runs' costs) and Updated (`<date time>`, empty when not known). With none it says "No merged bundles.", and while loading
  "Loading…". If `gh` failed to list the PRs, that error shows, and the
  PRs it last listed are kept.

- **Archived** (`#/archived`, opened by the "Archived" link in the Bundles
  board's header, beside "Merged"; the top bar has no Archived link, and its
  Bundles link is active here): every archived bundle, its stage `archived`,
  one whose PRs are all merged included. It loads from the same
  `GET /api/*` data as the board and reloads with it, and it has the same
  load errors and "Refresh from GitHub". Its heading is "Archived" with the
  count, under a "← Bundles" link back to the board, and the screen says once
  that unarchiving does not reopen a bundle's issues on GitHub. Then a table
  with one row per bundle, newest archived first (ties, and bundles with no
  archived time, in the order of their updated time), and the columns Bundle
  (its title, linking to its view), Parts (the number of parts), Archived
  (`<date time>`, empty when not known) and a last column, with no header,
  holding "Unarchive". Unarchive works as in
  the bundle's view (`POST /api/bundles/archive`, by ID, or by issue for an
  issue bundle with no ID) and does not ask first; while it runs that row's
  button is disabled, an error shows in the screen's error note, and on
  success the screen reloads and the bundle leaves the list, back on the
  board at the stage its parts give it. There are no other actions. With
  none it says "No archived bundles.", and while loading "Loading…".

The open issues and the `factory/` PRs are not fetched on each page load:
the server keeps a copy of them in its memory (never on disk; it goes when
the server stops), fetched with one `gh issue list` and one `gh pr list` at
the first request that needs them, again when a `post` or `build` job ends,
and on "Refresh from GitHub" (`POST /api/github/refresh`), with no timer;
the issues an archive closes (`POST /api/bundles/archive`) leave it.
When `gh` fails, the copy keeps the lists it last had and records the error.
The Bundles board and a bundle's view listen on `GET /api/github/events` while
open and reload each time the copy changes.

Between those fetches the copy is kept in sync with GitHub by a webhook. Once
listening, `zymase ui` runs
`gh webhook forward --repo=<owner/name> --events=issues,pull_request --url=http://127.0.0.1:<port>/webhook/github --secret=<random>`,
which creates a repository webhook and forwards its deliveries to the server,
and fetches the copy again once it has stayed up for 10 seconds (each time
it is started again, too). An issue opened, edited,
relabelled, reopened, closed or deleted on GitHub, or a `factory/` PR opened,
merged or closed, then shows on open pages without a reload. This needs:

- the gh-webhook extension: `gh extension install cli/gh-webhook`;
- admin rights on the repository, to create the webhook;
- no other `gh webhook forward` running for the repository, as GitHub allows
  only one at a time.

Without them the server works as above, fetching only at the first request,
after `post` and `build` jobs and on "Refresh from GitHub" (a forwarder that
fails at once, retried, fetches nothing), and the Bundles
screens show a notice saying why it is not syncing (`syncError`).

GitHub drops the forwarder's connection now and then (`websocket: close 1006
(abnormal closure)`), and `gh webhook forward` exits when it does. `zymase ui`
starts it again, after 1 second, then waits twice as long after each failure
in a row, up to 5 minutes; each start fetches the copy again, so nothing
changed meanwhile is missed, and the notice goes once it has stayed up for
10 seconds. The notice names the three needs above only when it failed
before that.

The API:

| Route                         | What it does                                                                 |
| ----------------------------- | ---------------------------------------------------------------------------- |
| `GET /api/jobs`               | the jobs, each with `ref` (what Bundles finds its bundle by: the bundle ID when its draft or idea has one), `commandLine` (the same command at a terminal) and `waitingSince` (in ms: when it began waiting for answers, or null when it is not waiting) |
| `DELETE /api/jobs`            | remove the jobs that have ended: `{ cleared }`                               |
| `POST /api/jobs`              | `{ command, target, comment?, opts? }`: start a job; 400 for input `zymase` would reject, 409 while a job writing the same files runs (a draft or revise of the same draft, a build of the same issue) |
| `GET /api/jobs/:id`           | one job, as `GET /api/jobs` gives it; 404 for an unknown ID |
| `GET /api/jobs/:id/events`    | server-sent events: every event so far, then new ones, ending after `exit`   |
| `POST /api/jobs/:id/stop`     | stop a running or waiting job, which ends with exit code 130; 409 once it has ended |
| `POST /api/jobs/:id/answers`  | `{ answers: string[] }` or `{ confirm: boolean }`; 409 when the job is not waiting |
| `GET /api/packets`            | the drafts, with their title, issue, `bundle` (the ID in the marker, or null), part, lint result, `images` (the count of their images), `modifiedAt` (the file's modified time, in ms), `blockedBy` (the issue numbers their Blocked by section names, `[]` for none), `blockedByParts` (the `#part-<n>` numbers it names) and `scope` (the paths in backticks under Scope) |
| `GET`, `PUT /api/packets/:file` | read or write one draft (`{ text }`); a name with a path separator, `..` or no `.md` ending gets 400 |
| `GET /api/runs`               | the runs' `result.json` records, newest first, each with its `bundle` (or null) and `finishedAt`, the record file's modified time (ms) |
| `GET /api/runs/leftovers/:issue` | `{ worktrees, branches }`: what an earlier run of the issue left, which `zymase build` will not start over without `--force`, found even when that run wrote no `result.json`; 400 for an issue that is not a number |
| `GET /api/bundles`            | `{ bundles }`: the bundle records in `.factory/bundles/`, a file that cannot be read left out |
| `POST /api/bundles/archive`   | `{ id, archived }` or `{ issue, archived }` (`archived` true or false): archive or unarchive the bundle as `zymase archive` and `zymase unarchive` do (`archiveBundle` in `lib/archive.mjs`), minting a record with `idea: { issue }` for an issue with no bundle when archiving, and give `{ bundle, closed, errors }`; the closed issues leave the server's copy. 404 when there is no such bundle, 400 for a malformed ID or any other body |
| `GET /api/ideas`              | `{ local, issues, issueTimes, issuesError?, syncError? }` (`syncError`: why the copy is not kept in sync with GitHub, as on `GET /api/prs`): the local ideas with their file, first line, text (without the bundle line), `bundle` (the ID from that line, or null), stage (`idea`, `draft`, or `posted` with its `issue`), `images` (the count of its images) and `modifiedAt` (its file's modified time, in ms), and the open issues with no draft (`number`, `title`, `url`, `createdAt`, `updatedAt`: when GitHub says it was opened and last updated, ISO 8601), as `zymase idea` lists them, from the server's copy of the issues, and `issueTimes`, `{ [number]: { createdAt, updatedAt } }` for every open issue in the copy, drafted or not; when `gh` failed, `issuesError` says why, the issues are the last ones fetched (none, if none were), and the local ideas still come |
| `POST /api/ideas`             | `{ text, force? }`: write `.factory/ideas/<key>.md` as `zymase idea` does, minting its bundle, and give `{ file, path, text, bundle }` (`text` without the bundle line); 400 for empty text, 409 when the file exists and `force` is not given |
| `PUT /api/ideas/:file`        | `{ text }`: write an existing idea's new text to `.factory/ideas/<file>`, under the same file name even when its first line changes, keeping the file's own bundle line (an idea with none stays without one) and ignoring any bundle line in the body, and give `{ file, path, text, bundle }` (`text` without the bundle line); its images and bundle record stay as they are; 400 for a name that is not an idea's file name, a `text` that is not a string or is empty once any bundle line is removed; 404 for no such idea |
| `GET /api/ideas/:file/images` | `{ images: [{ name, url }] }`: the idea's images in `.factory/ideas/<key>.images/`; 400 for a name with a path separator, `..` or no `.md` ending, 404 when the idea does not exist |
| `POST /api/ideas/:file/images` | multipart, one or more `image` fields: add each as `image-<n>.<ext>` (`addLocalImage` in `lib/packet.mjs`), all or none, and give the list (201); 400 with why for a file that is not a PNG, JPEG, GIF or WebP image, one over 10 MB, an 11th image, or no `image` field; 413 for a body over 10 images of 10 MB. The images are references for draft and revise only, not uploaded to GitHub |
| `GET /api/ideas/:file/images/:name` | the image's bytes, with its content type and `x-content-type-options: nosniff`; 400 for a name with a path separator or `..`, 404 for no such image |
| `DELETE /api/ideas/:file/images/:name` | remove the image and give the list |
| `GET`, `POST /api/packets/:file/images`, `GET`, `DELETE /api/packets/:file/images/:name` | the same for a draft's images in `.factory/packets/<key>.images/`, a later part of a split (`<key>-<n>.md`) using its first part's; for a draft of an issue (`<n>.md`, `<n>-<m>.md`) `POST`, and `DELETE` of an image it has, give 400 (`a draft of issue #<n> takes its images from the issue; add them there`; a `DELETE` of an image it does not have gives 404), while `GET` still lists and serves its images |
| `GET /api/prs`                | `{ prs, prsError?, syncError? }` (`syncError`: why `gh webhook forward` is not running, so the copy is not kept in sync): the pull requests in any state from `factory/` branches (`number`, `title`, `url`, `state`, `headRefName`, `createdAt`, `updatedAt`: when GitHub says it was opened and last updated, ISO 8601), from the server's copy of the PRs (one `gh pr list --search head:factory/`, up to 200 `factory/` PRs); when `gh` failed, `prsError` says why and `prs` are the last ones fetched (none, if none were) |
| `POST /api/github/refresh`    | fetch the server's copy of the issues and PRs again; `{ issuesError?, prsError? }` |
| `GET /api/github/events`      | server-sent events: a `changed` event each time the server's copy of the issues and PRs changes |
| `GET /api/server/events`      | server-sent events: a `server` event with `{ id, repo, update }` at once and each time `update` changes; `id` is new each time the server starts, so a page that sees it change reloads |
| `POST /webhook/github`        | a GitHub webhook delivery from `gh webhook forward`: 401 unless `X-Hub-Signature-256` is the body's HMAC-SHA256 with the secret the server made at start; then `issues` (opened, reopened, edited, labeled, unlabeled; closed, deleted, transferred) and `pull_request` deliveries update the server's copy, and any other event changes nothing (204); 400 for a malformed body |

The app is React, built with Vite from `ui/` into `ui/dist/`, which the
published package carries (`prepack` builds it). In a checkout, build it with
`pnpm run build:ui`; until then `zymase ui` serves a page that lists most of the API
and says to. `pnpm run dev:ui` serves the app with Vite and proxies `/api` to
a running `zymase ui` on port 4747 (or `ZYMASE_UI_PORT`).

## Developing

```sh
pnpm install
pnpm run lint
pnpm run typecheck
pnpm run test
pnpm run build:ui   # the web app, into ui/dist/
```

CI (`.github/workflows/ci.yml`) runs the same three on every push to `main`
and every pull request. The tests use a station config fixture
(`test/station-config.mjs`) and a copy of the factory issue template
(`test/fixtures/factory-issue-template.yml`), not any one repository's.
Design decisions are in [DECISIONS.md](DECISIONS.md).
