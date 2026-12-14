# Brainstorming an idea before drafting it

Dec 13, 2026, rjwebb/zymase#184.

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
