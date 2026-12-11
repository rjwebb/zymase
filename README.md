# zymase

A factory station for GitHub repositories. `zymase build` works one GitHub
issue, written as a task packet, through one headless Claude Code session to
exactly one terminal state: `PR_READY`, `NO_OP`, `ESCALATE` or
`RETRYABLE_FAILURE`. `zymase draft`, `revise`, `check` and `post` draft,
revise, check and post those packets, and `zymase ui` runs them from a local
web app. It assumes a pnpm repository (see [Requirements](#requirements)).

## Installing

```sh
pnpm add --save-dev --save-exact @rjwebb/zymase
pnpm exec zymase init     # the factory issue template and .factory/config.json
pnpm exec zymase doctor   # check the repository and this machine are ready
```

`pnpm exec zymase --help` lists the subcommands, and
`pnpm exec zymase <subcommand> --help` describes one. What each behaviour does
is written in comments next to the code that does it: the station config on
`DEFAULT_CONFIG` in `lib/factory.mjs`, a run in `lib/build.mjs` and
`lib/factory.mjs`, packets in `lib/packet-command.mjs`, the web app's API in
`lib/ui-server.mjs`, and its screens in `ui/src/`.

### Upgrading from 0.1.0

0.2.0 replaces the `factory` and `packet` commands with `zymase`, with no
alias: `packet draft|revise|check|post` is `zymase draft|revise|check|post`,
and `factory` is `zymase build`. See [CHANGELOG.md](CHANGELOG.md).

### Requirements

`zymase doctor` checks each of these but Node's version.

- Node 24 or later.
- pnpm, named by the root `package.json`'s `packageManager` field, a root
  `pnpm-lock.yaml`, or both; the only package manager supported so far.
- Root `lint`, `typecheck` and `test` package scripts, the station's checks.
- The factory issue template, `.github/ISSUE_TEMPLATE/factory.yml`, which
  `zymase init` writes.
- `claude` (Claude Code), signed in with `/login`, and `gh`, signed in.
- To run the checks sandboxed: `sandbox-exec` on macOS (built in), or
  `bubblewrap`, `socat` and `ripgrep` on Linux.

## Developing

```sh
pnpm install
pnpm run lint
pnpm run typecheck
pnpm run test
pnpm run build:ui   # the web app, into ui/dist/
pnpm run dev:ui     # serve it with Vite, proxying /api to zymase ui on 4747
```

`dev:ui` proxies `/api` to a running `zymase ui` on port 4747, or on
`ZYMASE_UI_PORT`. CI (`.github/workflows/ci.yml`) runs lint, typecheck and
test on every push to `main` and every pull request. Design decisions are in
[DECISIONS.md](DECISIONS.md).
