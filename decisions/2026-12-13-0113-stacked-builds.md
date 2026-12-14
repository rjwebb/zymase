# Stacked builds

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
