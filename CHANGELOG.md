# Changelog

## 0.3.0 (unreleased)

- `zymase ui` no longer runs `gh` on each load of the Ideas and Work screens.
  It keeps a copy of the open issues and the `factory/` PRs in its memory,
  fetched at the first request, again when a `post` or `build` job ends, and
  on the new "Refresh from GitHub" button (`POST /api/github/refresh`); when
  `gh` fails it keeps the last lists and shows the error. Open Ideas and Work
  screens reload when the copy changes, from the new server-sent events
  stream `GET /api/github/events`. See README.md "Web UI".

- `zymase ui`'s Work screen shows each part's pull request as `#<number>`
  linking to it, with its state (`OPEN`, `MERGED`, `CLOSED`), from the new
  `GET /api/prs` (one `gh pr list` of the `factory/` branches' PRs). An item
  whose every part's PR is merged is at the new stage `merged` and hidden
  from the list, though it still opens from Ideas; when `gh` fails, its error
  is shown and nothing is hidden. See README.md "Web UI".

- `zymase ui`'s Work screen replaces the Packets and Runs screens. It lists
  each piece of work once: an idea (local, or an open GitHub issue with no
  draft) with its draft's parts and each part's latest run, at its stage
  (idea, draft, posted or built), with the actions for that stage: Draft;
  the draft editor, Check, Revise… and Post; and Build, which opens New job
  for a part that already has a run. The Ideas screen's "Packets" button is
  now "Work" and opens Work at that idea. See README.md "Web UI".

- `zymase ui`'s New job screen lists the drafts in `.factory/packets/` under
  the target on the check, post, revise and build tabs (build only the posted
  ones); clicking one fills the target. The revise tab's target reads "issue
  number or draft key".

- `zymase revise` also takes a draft with no issue number, by its draft file
  (`.factory/packets/some-idea.md`) or its key (`some-idea`), and so do
  `zymase ui`'s revise jobs and the Packets screen's "Revise…". A target that
  is none of an issue number, a draft file or a key exits 2 with "Not an
  issue number, draft file or draft key."

- `zymase ui` serves a local web app (Hono, React and Vite) that runs `draft`,
  `revise`, `check`, `post` and `build` as jobs, streams their output and
  their Claude Code sessions, takes answers to their questions, edits drafts
  and lists runs. It listens on 127.0.0.1 only and requires the token it
  prints. See README.md "Web UI".
- The existing subcommands' arguments, options, output and exit codes are
  unchanged. Inside, `packetCommand()` and `build()` return their exit code
  and take an I/O object (`lib/io.mjs`) instead of exiting the process and
  writing to the terminal, and `runSession()` passes each stream-json event
  to an `onEvent` callback.
- New dependencies: `hono`, `@hono/node-server`, `react` and `react-dom`; the
  package also carries the built app in `ui/dist/`.
- `zymase post` ends every issue body it writes (issues it opens or updates,
  and every part of a split) with a footer saying the issue was drafted with
  zymase by a Claude Code session. The footer is added once, at post time;
  draft files are unchanged. See README.md "Writing task packets".
- `zymase idea "<description>"` writes an idea down in
  `.factory/ideas/<key>.md` (ignored by git) without starting a session, and
  `zymase idea` lists the local ideas with their stage (idea, draft or
  posted #<n>), then the open GitHub issues that have no draft (no
  `.factory/packets/<n>.md` and no `factory` label). `zymase draft
  .factory/ideas/<key>.md` drafts from an idea file into
  `.factory/packets/<key>.md`. `lib/packet.mjs` exports `draftKey`,
  `ideaStage` and `listIdeas`. Drafts from an issue number or a description
  keep the keys they had. See README.md "Writing task packets".

## 0.2.0

**Breaking.** The `factory` and `packet` binaries are replaced by one binary,
`zymase`, with a subcommand for each job. There are no aliases for the old
names.

| 0.1.0                   | 0.2.0                   |
| ----------------------- | ----------------------- |
| `packet draft <target>` | `zymase draft <target>` |
| `packet revise <issue>` | `zymase revise <issue>` |
| `packet check <target>` | `zymase check <target>` |
| `packet post <file>`    | `zymase post <file>`    |
| `factory <issue>`       | `zymase build <issue>`  |

Arguments, options and defaults are unchanged. Repositories that upgrade
change their package scripts or invocations (such as `"factory": "factory"`
and `"packet": "packet"`) to `pnpm exec zymase <subcommand>`.

## 0.1.0

The first published release: the factory station as it ran inside bobnet,
with the `factory` and `packet` commands.
