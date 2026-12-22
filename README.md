# zymase

A factory station for GitHub repositories. `zymase build` works one GitHub
issue, written as a task packet, through one headless Claude Code session to
exactly one terminal state: `PR_READY`, `NO_OP`, `ESCALATE` or
`RETRYABLE_FAILURE`. `zymase idea`, `draft`, `revise`, `check` and `post` note,
draft, revise, check and post those packets, and `zymase ui` runs them all from
a local web app. `build`, `draft` and `revise` can run their session with
OpenAI's Codex CLI instead (`--runner codex`).

## Installing

```sh
pnpm add --save-dev --save-exact @rjwebb/zymase
pnpm exec zymase init     # the factory issue template, .factory/config.json and .gitignore entries
pnpm exec zymase doctor   # check this repository and machine are ready
```

### Upgrading from 0.3.0

`zymase build --stack-on` is removed: an issue builds from main once every
issue its Blocked by names is closed. Drop `--stack-on` from any script that
passes it. Open stacked PRs are left alone: merge or rebase them by hand.

Drafts now make one bundle per packet. Right after upgrading, and before
`zymase ui`, run `pnpm exec zymase backfill`, then `pnpm exec zymase unsplit`
(`pnpm exec zymase unsplit --dry-run` first to preview), which makes each part
of an old split its own bundle. Until unsplit runs, the parts of an old split
show as separate drafts sharing one bundle, and nothing else warns about this.

`zymase post --parts` is removed: post each draft with `zymase post <file>`.

`zymase brainstorm` is removed: write an idea with `zymase idea` and draft it
with `zymase draft`. Idea files a brainstorm wrote are ordinary ideas; their
`.factory/ideas/<key>.jsonl` logs can be deleted.

### Upgrading from 0.1.0

0.2.0 replaces the `factory` and `packet` commands with `zymase`, with no
alias: `packet draft|revise|check|post` is `zymase draft|revise|check|post`,
and `factory` is `zymase build`.

### Requirements

`zymase doctor` checks each of these but Node's version, whether `claude` is
signed in, whether pnpm itself is installed, and `codex`. `zymase doctor
--runner codex` checks that `codex` is on PATH in place of `claude`, but not its
version or sign-in.

- Node 24 or later.
- pnpm, named by the root `package.json`'s `packageManager` field, a root
  `pnpm-lock.yaml`, or both; the only package manager supported so far.
- Root `lint`, `typecheck` and `test` package scripts, the station's checks.
- The factory issue template at `.github/ISSUE_TEMPLATE/factory.yml`, which
  `zymase init` writes.
- `claude` (Claude Code), signed in with `/login`, and `gh`, signed in.
- Only for `zymase build`, `draft` and `revise` with `--runner codex`: `codex`
  0.179.0 or later (it needs permission profiles), signed in with `codex login`.
- To run the checks sandboxed: `sandbox-exec` on macOS (built in), or
  `bubblewrap`, `socat` and `ripgrep` on Linux.

## How it behaves

`pnpm exec zymase --help` lists the subcommands, and
`pnpm exec zymase <subcommand> --help` describes one. The rest is in comments
next to the code: a build run in `lib/build.mjs`, the station config on
`DEFAULT_CONFIG` in `lib/factory.mjs`, packets in `lib/packet-command.mjs`, the
web app's API in `lib/ui-server.mjs` and its screens in `ui/src/`. Design
decisions are in [decisions/](decisions/), one file per decision.

## Developing

```sh
pnpm install
pnpm run lint
pnpm run typecheck
pnpm run test
pnpm run build:ui   # the web app, into ui/dist/
pnpm run dev:ui     # Vite, proxying /api to a zymase ui on 4747 (or ZYMASE_UI_PORT)
```

CI (`.github/workflows/ci.yml`) runs lint, typecheck and test on every push to
`main` and every pull request, with a station config fixture
(`test/station-config.mjs`) and a copy of the issue template
(`test/fixtures/factory-issue-template.yml`).
