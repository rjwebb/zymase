# Changelog

## Unreleased

- On the Bundles board, clicking a card (or a row's Open) opens its bundle's
  view in a modal over the board, at `#/bundles/<id>`, in place of the side
  panel with the card's summary; the board takes the full width. Close,
  Escape or a click outside the modal closes it, asking first while a draft
  has unsaved edits. Reloads, Back and links keep the modal open, and the old
  `#/bundles/<id>` and `#/work/<key>` links now open it there. `#/bundle/<id>`
  is still the bundle's view on a page of its own.

- A bundle's view shows a local idea's text rendered as Markdown (headings,
  lists, code, links), as drafts are, in place of the raw text.

- The answer drawer on the Bundles board shows the split a draft or revise
  asks to keep ("keep the n packets?"): the session's reason for it and each
  part's title, opening to its draft rendered as Markdown, above Yes and No.

- A bundle's view (its modal and its own page) is reordered around its
  parts. Under the title: one small line with the created and updated times
  and the bundle ID shortened (click to copy); a summary such as "2 parts ·
  #164, #165 · both posted · next: Build #164"; and a stage strip of the
  board's columns and Merged, with how many parts are at each. Then the
  parts, then the idea in a box that starts closed once the bundle has parts.
  "Refresh from GitHub", "Draft again…" and "Archive (not planned)…" moved
  into a "⋯" menu by the title.
- A part in a bundle's view no longer folds: its head is its title and,
  under it, part n of m, its issue, its status (draft, posted, building, PR
  open, merged…), what it waits on ("waits on part 1 (#164)") and lint.
  "lint ok" replaces the bare ✓.
- A part leads with what to decide or do now, in a sentence with its
  buttons: "PR #166 is ready: review it and merge it on GitHub." with the
  run's reasons and cost, "Review PR #166 ↗" and "Build again…"; "#165 is posted
  and ready to build." with Build…; "Build #165 once part 1 (#164) is
  merged." with "Build anyway…"; a closed PR or a run with no PR with
  "Build again…"; a draft with Post…. Under it, the packet (its file, issue, run
  and PR times, Edit, Check, Revise, "Update issue…", images and draft text)
  is folded once the part is posted, and open on a draft not posted yet.
- "Add images" is a small "+ Add image" link, its note now its tooltip, and
  drafts and the idea take the bundle modal's full width.
- A bundle's address can name an open part: `#/bundles/<id>/part/<n>` (and
  `#/bundle/<id>/part/<n>`) opens that part's packet and scrolls to it.
  Clicking a part's card on the board does the same, and opening or closing a
  packet updates the address without adding to the history.

## 0.3.0

- In `zymase ui`, a part that has already been built (it has a run, whatever
  its state and with or without a PR, or an open PR) labels its build button
  "Build again…": on the board's side panel of a Ready to Merge card or of a
  Building card whose run ended, and on the bundle view's per-part button.
  A Ready to Merge card's side panel also has a "View PR" button that opens
  the part's PR on GitHub.

- A root CLAUDE.md, read by `zymase draft` and `zymase build` sessions in this
  repository, says where each behaviour is documented next to the code, and
  to keep README.md out of a packet's Scope unless the change alters what
  README.md holds: what zymase is, installing, upgrading, requirements or
  developing.

- README.md is cut to what zymase is, installing, upgrading, requirements and
  developing. Its reference to every behaviour moved next to the code: each
  subcommand's `zymase <subcommand> --help`, the module comment of
  `lib/build.mjs` for how a run goes, the comments on `DEFAULT_CONFIG` in
  `lib/factory.mjs` for the station config, and comments in `lib/` and
  `ui/src/` for packets, the API routes and the web UI's screens. No
  behaviour changed.

- A station session no longer hangs after giving its result while a
  background Bash command it started (such as a long `sleep` meant as a
  heartbeat) is still running: once only such commands are left, the
  station waits a minute and then stops `claude`, keeping the result.
  Subagents still running are waited for as before.

- `zymase build` escalates a run that changes an escalating path (the
  config's `escalate` paths, `.github/`, `.claude/`, the station config and
  the rest) whatever the session claims: a `NO_OP` or `RETRYABLE_FAILURE`
  claim, or no valid claim, no longer hides such a change (README.md
  "Factory runs", step 5).

- A Scope path may be a bare name with no `/` or file extension, such as
  `lib` or `Makefile`, when it exists in the checkout, or any name written
  with a leading `./`. Before, such a name was dropped, so changes under it
  escalated as outside Scope (README.md "Factory runs", step 5).

- `zymase build --force` treats only `factory/` branches as an earlier run's
  leftovers: a branch of another name checked out in a station worktree is
  no longer named, or deleted (README.md "Factory runs", step 2).

- `zymase init` adds `.factory/packets/`, `.factory/ideas/`,
  `.factory/runs/` and `.factory/bundles/` to the root `.gitignore`, each
  that it does not already ignore (README.md "Installing").

- `zymase post` exits 1 when it cannot read a new issue's number from gh,
  as the draft is then left with no issue (README.md "Writing task
  packets").

- `zymase ui` lists the `factory/` PRs with `gh pr list --search
  head:factory/`, so up to 200 of them are kept however many other PRs the
  repository has, and refetches GitHub when its webhook forwarder has stayed
  up for 10 seconds rather than each time it starts, so a forwarder that
  keeps failing does not poll GitHub (README.md "Web UI").

- `zymase draft`, `revise` and `build` take `--effort <level>` (low, medium,
  high, xhigh or max), passed through to claude's `--effort`; any other level
  is refused with exit 2, and without it claude's default applies. In
  `zymase ui`, the Draft…, Draft again…, Revise… and Build… forms have an
  effort dropdown under "Options" beside the model; "default effort" sends
  none, the server refuses any other level, and "Copy command" includes
  `--effort` (README.md "zymase build", "Web UI").

- In `zymase ui`, the model under "Options" in the Draft…, Draft again…,
  Revise… and Build… forms is a dropdown of the claude CLI's aliases
  (default model, fable, opus, sonnet, haiku) in place of a text box.
  "default model" sends no model; `--model` at the terminal and the server
  still take any model name (README.md "Web UI").

- In `zymase ui`, the Merged and Archived screens are tables, one row per
  bundle, in place of a wrapping line each. Merged has the columns Bundle,
  Parts, PRs, Cost and Updated; Archived has Bundle, Parts, Archived and a
  last column with the Unarchive button (README.md "Web UI").

- On the Bundles board, a top-row card for a split with nothing posted (in
  Drafting or Ready to Review) shows how many parts it has, "2 parts" after
  its title, and its side panel says "draft · 2 parts" instead of "draft"
  (README.md "Web UI").

- `zymase ui` has an Archived screen (`#/archived`), opened by an "Archived"
  link beside "Merged" in the Bundles board's header. It lists every archived
  bundle, newest archived first, each with its parts, when it was archived
  and an Unarchive button, which unarchives it as the bundle's view does
  (README.md "Web UI").

- The Bundles board has a Ready to Merge column after Building. A part whose
  PR is open is in it, whatever state its build run ended in, unless a build
  of its issue is running or waiting again (then it is in Building); a part
  with a run and a closed PR, or none known, stays in Building. Its side
  panel offers "Build…" as a rebuild; nothing can be dragged onto it, and its
  cards snap back when dragged (README.md "Web UI").

- A local idea's text can be edited in the bundle view: "Edit…" opens it in
  the same dialog as a draft's (Save, Revert, Close, an "unsaved" badge), and
  Save writes it with the new `PUT /api/ideas/:file`, which keeps the file
  name and the idea's bundle line. "Draft…" and "Draft again…" save the
  idea's unsaved edits first ("Save and draft"). An archived bundle's idea
  stays read-only (README.md "Web UI").

- On the Bundles board, "+ New idea" opens its "What should change?" form in
  a modal over the board, like the Draft/Post/Build confirm dialog, instead
  of as a card at the top of the Ideas column: focus moves into it, Esc or
  Cancel closes it, and the top row no longer shows just because the form is
  open (README.md "Web UI").

- The Bundles board's Drafting column holds only bundles being drafted or
  revised (a draft or revise job running or waiting); a finished draft, and
  a split's unposted part, move to a new Ready to Review column, which
  offers Post…. Posted is renamed Ready to Build. The columns are Ideas,
  Drafting, Ready to Review, Ready to Build and Building (README.md "Web
  UI").

- The Bundles board has no Merged column: its columns are Ideas, Drafting,
  Posted and Building. A bundle whose parts are all merged leaves the board
  and is listed on the Merged screen; in the row of a partly merged split
  the merged parts have no card, and the row's header still counts them in
  "n merged". The Merged cell's 5-card cap and its "+n more" are gone
  (README.md "Web UI").

- `zymase ui` has a Merged screen, `#/merged`, opened by a "Merged" link in
  the Bundles board's header. It lists every bundle whose parts all have a
  merged PR (not a partly merged split, nor an archived bundle), newest
  first, one line each with its title (linking to its view), its parts,
  each part's PR, its cost and when it was last updated, and links back to
  Bundles. The top bar's Bundles link stays active there (README.md "Web
  UI").

- `zymase ui` has no left sidebar any more: a bar across the top holds
  `zymase`, Bundles, the notify button and a **Jobs** button, with the update
  notice and errors under it, and the screen below takes the full width. The
  Jobs button shows the waiting count and total cost, turns amber while a job
  waits, and opens the job list (the same rows and "Clear finished") as a
  dropdown that closes on choosing a job, Escape or a click outside it
  (README.md "Web UI").

- On the Bundles board, "+ New idea" is a button in the page header that
  opens a form (now a modal, see above), in place of the
  New idea box above the board. It asks "What should change?" with a hint,
  keeps the image upload, and has a "Start drafting right away" checkbox
  (off by default): "Add idea" leaves the card waiting in Ideas, and "Add
  and draft" starts a draft with draft's default options (up to $2 a
  round). ⌘↵/Ctrl-Enter adds and Esc cancels. The new card shows on the
  board, which stays open; adding an idea no longer opens its view
  (README.md "Web UI").

- On the Bundles board, an idea whose draft job is running or waiting sits in
  Drafting, not Ideas. Its side panel reads "idea · drafting" and offers no
  next step (so no second "Draft…") until its draft is written, apart from
  Answer while the draft waits. A draft that ends without writing a packet
  puts the card back in Ideas (README.md "Web UI").

- The job view's header names the job: a breadcrumb (Bundles › bundle ›
  part), a name such as "Check part 4" or "Build #12", one line saying what
  that kind of job does and changes, a status chip with how long it has run,
  the cost so far and the model (README.md "Web UI").

- The job view opens on a Steps view: each tool call in plain words (`Read
  lib/packet.mjs`, `Searched "SECTION_ORDER" in lib`, `Ran pnpm test`),
  thinking, prose, printed lines, turn costs and the exit, each with its time
  since the job started, the newest marked live while the job runs. A "Steps
  | Raw log" toggle shows the old log. Each event of GET /api/jobs/:id/events
  now carries `at`, when it was recorded (README.md "Web UI").

- Opening a finished split draft with no part posted shows a review screen:
  the parts with a checkbox each and a note on their size, the chosen part's
  draft with Edit, Revise and "Check against code", and "Post n issues"
  (only the ticked parts, in one job) or "Keep as draft". A ticked part
  blocked by an unticked one is warned about before posting. On the board,
  such a bundle's card offers "Review…" instead of Post, and Post on a draft
  part's card in a bundle's row posts that part alone. The bundle record
  gains `draft`, the time and cost of its latest draft and every revise
  since (`draft` starts it again, `revise` adds to it), and GET
  /api/packets gives each draft `scope` and `blockedByParts` (DECISIONS.md
  "Bundles").

- `zymase post --parts <list>` (such as `--parts 1,3`) posts only the chosen
  parts of a split and leaves the others as drafts. Only the chosen parts are
  linted; the question is `post <k> issues?`; a number outside the split, or
  `--parts` on a draft that is not split, posts nothing and exits 1. A chosen
  part blocked by a part still a draft is posted with a warning and keeps its
  `#part-<n>` until that part is posted, when its issue is edited to fill it
  in. A web app post job takes the same list as its `parts` option. Without
  `--parts`, `post` is unchanged (README.md "post", DECISIONS.md "Posting
  part of a split").

- On the Bundles board, a waiting job's questions open in a drawer over the
  board instead of the job screen: from the card's new "Answer n questions"
  button, the side panel's "Answer n questions" (was "Answer", which opened
  the job) and the header's "n waiting on you", now a button that opens the
  job that has waited longest. The drawer names the job, its bundle, part,
  issue, how long it has waited and its cost; gives each question a text box
  and buttons for its `(a)`/`1.` or yes/no choices, which put the label at
  the start of the box and keep any comment; shows a confirm's Yes and No;
  lists Claude's recent steps, collapsed; and has "Send answers and
  continue", "Later" and "Stop job" (with a second click). The side panel's
  status link and job list still open the job screen (README.md "Answer
  drawer", "Bundles").

- `GET /api/jobs` now gives each job `waitingSince`: when it began waiting
  for answers (ms), or null when it is not waiting. It goes back to null
  once the job is answered or stopped (README.md "Web UI", the API table).

- On the Bundles board, a card can be dragged to the next column within its
  own row: an idea dropped on Drafting, or a posted part dropped on Building
  (that one part, never a whole bundle), opens the step's confirm dialog
  before anything runs. Only the allowed cell is highlighted; every other
  move, a Building card dropped on Building included, snaps back, and
  "Cancel, put it back" leaves the card where it was. A blocked part
  dropped on Building gets the dialog's refusal and its "Build #n instead"
  (README.md "Bundles").

- On the Bundles board, the side panel's "Draft…", "Post…" and "Build…"
  buttons open a confirm dialog in place of the inline forms. It says what
  the step will do, roughly how long it takes and what it costs (the median
  of the 10 most recent jobs of that command that ended well, or "No earlier
  <command> runs to go by"), and offers the step's options, with Start and
  "Cancel, put it back". A blocked part's dialog refuses to build, naming the
  open issue it is blocked by, and offers "Build #n instead", which is
  refused in turn when #n is itself blocked (README.md "Bundles").

- `zymase check` now warns when the repository's issue template,
  `.github/ISSUE_TEMPLATE/factory.yml`, has drifted from the packet's
  sections, naming each missing, extra or misordered section and any whose
  required flag differs (`zymase init --force` rewrites it), and when the
  template is missing (`zymase init` writes it). Neither warning changes the
  exit code (README.md "Writing task packets").

- `zymase build` now starts every run with `zymase doctor`'s checks, the
  sandbox start included, and stops on any failure: it writes each failed
  check to stderr as `zymase build: <name>: <detail>` with its fix and exits
  1 before `gh repo view`, any worktree, run directory or file write. A
  repository without a `test` script, a machine that cannot sandbox, or a
  missing `claude` no longer costs a worktree, an install and a session
  (README.md "Factory runs").

- A new `zymase doctor` checks that a repository and this machine are ready
  for the station before a `zymase build` run finds out partway through: the
  root `lint`, `typecheck` and `test` scripts, the package manager, the
  station config, the issue template's sections, `gh`'s login and
  repository, `claude` on PATH, and whether `srt` can start the sandbox. It
  prints `✓ <name>` or `✗ <name>: <detail>` and what to do for each, and exits
  1 when any check fails, 0 otherwise (README.md "Installing",
  "Requirements").

- A new `zymase init [--force]` sets a repository up for the station: it
  writes the factory issue template, `.github/ISSUE_TEMPLATE/factory.yml`,
  now generated from the packet's sections (`issueTemplate()` in
  `lib/factory.mjs`), and a starter `.factory/config.json` with every field at
  its default. A file that exists is left as it is unless `--force` is given,
  and it prints one line per file. It needs no package manager, calls no git
  or gh, and exits 1 outside a git checkout (README.md "Installing",
  "Station config"; DECISIONS.md "The issue template ships with the
  station").

- In the web UI a job you start appears in the sidebar's Jobs list as soon
  as the server accepts it, when the action's form closes, not a second or
  more later at the list's next refresh, which waited while the job's first
  `gh` and `git` calls held up the server (README.md "Web UI").

- `zymase build --dry-run` and the web UI's Build "dry run" option are
  removed. `zymase build 123 --dry-run` now exits 2 as an unknown option;
  `zymase check` checks a packet (README.md "zymase build", "Web UI").

- `zymase build` gives its sandboxed checks a scratch directory (their
  `TMPDIR` and `XDG_CONFIG_HOME`) in the system's temporary directory, not
  the run's `sandbox/` directory in `.factory/runs/`. srt always denies
  writes to `.git/config` and `.git/hooks` beneath the station's working
  directory, so a test that ran `git init` in its `TMPDIR` failed at the
  station alone (README.md "Factory runs", step 4).

- In the web UI the Build form offers force whenever `zymase build` would
  ask for it: when an earlier run of the issue left a worktree or branch,
  even a run that stopped before writing its `result.json`, and on an idea
  that is an issue as well as on a draft's part. A new `GET
  /api/runs/leftovers/:issue` gives those worktrees and branches, found as
  `zymase build` finds them (README.md "Web UI").

- In the web UI the Job view's header shows the date as well as the time
  the job started (`started <date time>`), not only the time of day
  (README.md "Web UI").

- In the web UI an issue's and a PR's `#n` show when GitHub says it was
  opened and last updated (`created <date time> · updated <date time>`), and
  a bundle's updated time, and so its place in the Bundles list, also counts
  its issues' and PRs' updates on GitHub. `gh issue list` and `gh pr list`
  now ask for `createdAt` and `updatedAt`; `GET /api/ideas` gives them on
  its issues and in a new `issueTimes` for every open issue, and `GET
  /api/prs` gives them on each PR (README.md "Web UI").

- In the web UI the Bundles list shows when each bundle was last updated
  (the latest of its local idea's and drafts' modified times and its runs'
  finished times) and lists the bundles newest first. A bundle's view shows
  when it was created (its record's `created`, or else the oldest of those
  times) and updated, and each part shows when its draft was modified and
  when its run finished. `GET /api/packets` and `GET /api/ideas` give each
  draft and local idea a `modifiedAt` (README.md "Web UI").

- `zymase ui` starts `gh webhook forward` again when it exits, as it does
  when GitHub drops its connection (`websocket: close 1006`): after 1 second,
  doubling after each failure in a row up to 5 minutes, fetching the GitHub
  copy again each time. The "not syncing with GitHub" notice says when it
  will try again, goes once the forwarder has stayed up for 10 seconds, and
  names the extension, admin rights and single-forwarder needs only when it
  failed before that (README.md "Web UI").

- In the web UI, starting a job (Draft, Check, Revise, Post, Build, Run
  again) no longer opens the job's page; it appears in the sidebar, which
  marks it when it waits on a question (README.md "Web UI").

- `zymase draft` and `zymase revise` ask questions that can be answered
  briefly: each is one line, put as a yes/no question or as lettered (or
  numbered) choices, `(a) …, (b) …`, and names the answer or option the draft
  assumes. An answer can be just `yes` or a letter, plus any comment that
  qualifies it, as in `b, but keep the old flag for one release`; answers stay
  free text (README.md "zymase draft").

- In the web UI the page title names the screen and the repository, as in
  `Bundles | zymase @ rjwebb/bobnet`, a bundle's title or a job's command
  line in place of `Bundles`, so tabs for several repositories tell apart.
  The repository is GitHub's `owner/name`, from the `gh repo view` call
  `zymase ui` already makes, or the checkout directory's name when gh cannot
  find it; jobs waiting for you are counted in front, `(2) Bundles | zymase
  @ rjwebb/bobnet`, in place of `(2) zymase: waiting for you`. The `server`
  event of `GET /api/server/events` gains `repo` (README.md "Web UI").

- In the web UI, images can be uploaded to a local idea and to a draft, and
  viewed and removed there: "New idea" has a file input, a bundle's view
  shows the idea's and each open part's images as thumbnails with Remove and
  "Add images", and the list shows a local idea's image count. They are kept
  in `.factory/ideas/<key>.images/` and `.factory/packets/<key>.images/` and
  are references for draft and revise only, not uploaded to GitHub, as the
  screen says beside each upload. A draft of a GitHub issue takes no uploads;
  its images are shown read-only. New routes: `GET` and `POST
  /api/ideas/:file/images`, `GET` and `DELETE /api/ideas/:file/images/:name`,
  and the same under `/api/packets/:file/images`; `GET /api/ideas` and `GET
  /api/packets` give each idea's and draft's `images` count (README.md "Web
  UI").

- `zymase backfill` gives the local ideas, drafts, session logs and build
  runs made before bundle IDs a bundle, so they have a record and can be
  archived like any other: it stamps each idea and draft and lists them in
  the record, matching a draft to its idea or issue's bundle and a run to its
  issue's. `--dry-run` says what it would do. Nothing goes to GitHub (README.md
  "Writing task packets").

- In the web UI's Markdown, HTML comments (a draft's `factory-packet` marker)
  are hidden, and section headings are bold again.

- When `gh webhook forward` fails, the web UI's "not syncing with GitHub"
  message gives gh's `Error:` line, not the last line of the usage gh prints
  after it.

- `zymase ui` keeps its copy of the open issues and `factory/` PRs in sync
  with GitHub: it runs `gh webhook forward` for the `issues` and
  `pull_request` events, which forwards the deliveries to a new
  `POST /webhook/github` route, signed with a secret made at each start, and
  the open Bundles pages update live. It needs the gh-webhook extension
  (`gh extension install cli/gh-webhook`) and admin rights on the
  repository, and only one forwarder can run per repository; without them
  the copy is fetched as before and the pages show why it is not in sync
  (`syncError` on `GET /api/ideas` and `GET /api/prs`) (README.md "Web UI").

- In the web UI a bundle's view shows each part's line once, as the header of
  a box that opens to the part, closed at first, instead of a list of the
  lines above the parts. An open part shows its actions first, then its draft
  rendered as Markdown; "Edit…" opens the text in a dialog with Save, Revert
  and Close, and a part with unsaved edits says so on its line (README.md
  "Web UI").

- `zymase ui` no longer prints or requires a token. Its URL is
  `http://127.0.0.1:<port>/`, and the API answers any request whose `Host` is
  `127.0.0.1:<port>` or `localhost:<port>`, with nothing else to send; it
  still listens on 127.0.0.1 only and gives 403 for any other `Host`
  (README.md "Web UI").

- In the web UI a bundle can be archived from its view: "Archive (not
  planned)…" asks first, then archives it as `zymase archive` does, closing
  its issues on GitHub as not planned and leaving its PRs alone, and
  "Unarchive" clears it without reopening the issues. The Bundles screen has
  an `archived` stage, which overrides the others and, like `merged`, is not
  shown at first; an archived bundle offers no actions until it is
  unarchived. The new route is `POST /api/bundles/archive` (README.md "Web
  UI").

- A bundle can be archived, marked not planned. Its record in
  `.factory/bundles/<id>.json` has an `archived` field, the time it was
  archived or `null` (an older record without it reads as `null`).
  `zymase archive <id or issue>` sets it and closes the bundle's issues with
  `gh issue close --reason "not planned"`, and nothing else on GitHub: PRs are
  left alone and no bundle ID is written. An issue with no bundle yet is
  given one. `zymase unarchive` clears the field and does not reopen the
  issues. `zymase idea` leaves out local ideas whose bundle is archived.
  The shared step is `archiveBundle` in `lib/archive.mjs` (README.md
  "Writing task packets").

- Local ideas and drafts can carry images. Put PNG, JPEG, GIF or WebP files
  (at most 10, 10 MB each) in `.factory/ideas/<key>.images/` and
  `zymase draft .factory/ideas/<key>.md` copies them into
  `.factory/packets/<key>.images/`, lists them in the prompt ("The idea holds
  n images") and says on stderr that it uses them as references. `revise`
  lists every image in the draft's images directory in its prompt, so images
  added after drafting reach the session. Local images are references for
  `draft` and `revise` only: `post` does not upload them to GitHub, so the
  `zymase build` session does not see them. `lib/packet.mjs` has helpers to
  list, add (checked by their bytes, size and count) and remove them
  (README.md "Drafting packets").

- In the web UI each bundle has a view of its own at `#/bundle/<id>` (its
  key for a bundle with no ID), opened from its idea's title on the Bundles
  list, and showing just that bundle: its ID, idea, parts, editors and
  actions, with a link back to Bundles. The bundle's key on the list is no
  longer a link, and the panel under the list is gone. A job's "Open its
  bundle" and a new idea open the same view. The older `#/bundles/<id>`,
  `#/bundles/<key>`, `#/bundles/<issue>` and `#/work/<key>` links still open
  the bundle's view, and `#/work` the list (README.md "Web UI").

- The web UI's Bundles screen groups by bundle ID: a bundle with an ID is
  keyed by it and holds what its record in `.factory/bundles/` lists and every
  draft, run and local idea stamped with it, and a record alone is a bundle.
  A PR joins it through the record's `prs` or `branches`, or a
  `factory/<n>-<id8>-` branch; nothing is read from GitHub for this.
  Artifacts with no ID are grouped as before. An open bundle shows its ID and
  its address is `#/bundles/<id>`; older `#/bundles/<key>`,
  `#/bundles/<issue>` and `#/work/…` links still find it, and a job's `ref`
  is the ID when its draft or idea has one. New `GET /api/bundles` gives the
  records, and `GET /api/packets` and `GET /api/runs` give each draft's and
  run's `bundle` (README.md "Web UI").

- Build runs belong to their issue's bundle, and the branch and worktree
  names have changed: a run's branch is now `factory/<n>-<id8>-<slug>` and
  its worktree `.claude/worktrees/factory-<n>-<id8>`, where `<id8>` is the
  first 8 hex characters of the bundle ID. `build` finds the ID locally (a
  draft for the issue, then the bundle holding it) and otherwise mints a
  bundle once the run gets past step 1, so building a hand-written issue
  starts one. `issue.json` and `result.json` gain `bundle`, the run's
  `images/` holds a `.zymase-bundle` file, and the bundle's record lists the
  run directory, the branch, the worktree and, with `--post`, the PR's
  number. `--dry-run` prints the ID, or that it would mint one. An earlier
  run's `factory/<n>-…` branch and `factory-<n>` worktree are still found,
  and removed with `--force`. The evidence, PR body and comments are
  unchanged: no bundle ID goes to GitHub but the `<id8>` in the branch name
  (README.md "Factory runs").

- Drafts carry their bundle's ID: the marker is now
  `<!-- factory-packet bundle=<uuid> issue=<n> part=<n> of=<total> -->`,
  with the same ID in every part of a split, parts a `revise` adds included.
  `draft` and `revise` take the ID from the draft on disk (`draft --force`
  keeps it), then the idea file, then the bundle holding the issue, and
  otherwise mint one, so drafting from an issue or a description now starts
  a bundle. The session log's first line is
  `{"type":"zymase_bundle","bundle":"<id>"}`, an issue's images directory
  holds a `.zymase-bundle` file, and the bundle's record lists the parts,
  the log and the images. `post` gives a draft with no ID one, and records
  each issue it opens or updates; posted issue bodies are unchanged and
  carry no bundle ID (README.md "Writing task packets").

- Each bundle now has its own ID, a UUID, and a local record,
  `.factory/bundles/<id>.json` (`lib/bundle.mjs`), listing its idea and what
  is made from it. `zymase idea "…"` and the Bundles screen's New idea box
  mint it: the idea file ends with `<!-- zymase-bundle <id> -->`, `zymase
  idea` prints the ID, and `--force` over an idea keeps its ID. The idea's
  title, the text `draft` works from and `GET /api/ideas`'s `text` leave the
  line out; `GET /api/ideas` and `POST /api/ideas` give the `bundle`.
  `.factory/bundles/` is ignored by git, and nothing about bundles is
  written to GitHub (README.md "Writing task packets").

- An idea with its packets (one, or the parts of a split from `draft` or a
  later `revise`), their issues, build runs and PRs is now called a
  **bundle** (README.md "Writing task packets"). `zymase ui`'s Work screen is
  renamed Bundles, at `#/bundles` and `#/bundles/<key>`; the old `#/work`
  and `#/work/<key>` links still open it. A job's "Open in Work" is now
  "Open its bundle". A build run's PR description and `result.json` are
  now called its evidence, so "bundle" has one meaning; their text is
  unchanged.

- `zymase ui`'s New job screen is gone, with its sidebar link and its
  `#/new` and `#/new/<command>?target=…` addresses (an old link opens a
  waiting job or Work): every job starts from Work. A job's target now comes
  from Work's list (its drafts, local ideas, open issues and runs) or from
  its New idea box, a limit the owner has accepted. A target that isn't listed, or a free-text description
  for draft, is still typed at the terminal (`zymase draft "…"`,
  `zymase build <n>`), or is added as a new idea first.

- `zymase ui`'s Work screen offers every subcommand's options in place
  (`ui/src/options.mjs`), so New job is no longer needed from there:
  "Draft…" has ask, model and budget; Revise adds model and budget; Post
  offers yes on a split; Build adds dry run, model and repairs. "Draft
  again…" drafts over an item's drafts with force, after saying what it
  overwrites. An open issue with no draft here has "Check" and "Build…". The
  "More options…" links are gone.

- `zymase ui --watch` restarts the server into new code when the zymase
  checkout it runs from moves (a `git pull`, say): it installs if the lockfile
  changed, builds the web app aside, and restarts on the same port and token
  once no job is running or waiting (`lib/ui-watch.mjs`). The new
  `GET /api/server/events` tells open pages of the pending update and of the
  restart, after which they reload, unless a draft has unsaved edits.
- `zymase ui` can stop a job: "Stop…" on the job view (`POST
  /api/jobs/:id/stop`) kills its running session or check and ends it with
  exit code 130. Under the hood `runSession()` and `checkCommand()` take an
  `AbortSignal`, which the I/O object (`lib/io.mjs`) carries as `signal`; the
  CLI passes none and is unchanged. The job view also has "Run again", "Copy
  command" (the same command at a terminal) and "Open in Work", and the
  sidebar shows each job's time, the jobs' total cost, failed jobs in red,
  and "Clear finished" (`DELETE /api/jobs`). Notifications, once allowed, say
  when a job starts waiting or ends while the tab is in the background.

- `zymase ui` keeps the screen in the address (`#/work/<key>`, `#/job/<id>`,
  `#/new/<command>?target=…`), so reloads, Back and links work, and opens on
  Work (or a job waiting for you) rather than New job. The Ideas screen is
  folded into Work: its "New idea" box is there, and Work's stage buttons
  show or hide each stage, merged included.

- `zymase ui`'s Work screen acts in place: Revise and Build open their
  options under the part instead of New job, Build says whether it will open
  a PR (post is ticked there), and Post asks first. Check, Revise and Post
  save unsaved edits before they run, leaving with unsaved edits asks first,
  and an editor whose file a job rewrote offers to load the new text. Work
  reloads when a job starts waiting or ends, scrolls to the item it opens,
  has a Close button, and shows lint warnings in the list. Errors can be
  dismissed; questions focus their first field and submit on Cmd/Ctrl-Enter.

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
