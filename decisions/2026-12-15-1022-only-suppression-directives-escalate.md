# Only suppression directives escalate, not prose or strings that mention them

Dec 15, 2026, rjwebb/zymase#228.

The lint-suppression check (rjwebb/bobnet#361) counts an added line only when
a comment on it starts with the directive: `//`, `/*` (with any extra `*`, as
in `/**` or JSX's `{/*`) or `<!--`, then optional whitespace, then
`biome-ignore` or `eslint-disable` (in any of their forms) in any file but
Markdown, or `@ts-ignore`, `@ts-expect-error` or `@ts-nocheck` in a TypeScript
file. For `@ts-`, the leading `*` of a block-comment line also opens the text,
as TypeScript reads it. The comment may follow code on the line.

A doc comment that names a directive later in its text, a word in backticks,
or a string literal that holds one (such as a test fixture) no longer
escalates. zymase documents these words and puts them in the session's rules
prompt, so every edit to that text used to escalate a run that had correctly
claimed PR_READY.

The check is a line-level heuristic, not a tokenizer: it skips quoted strings
on the line, but knows nothing of strings or comments that span lines.
