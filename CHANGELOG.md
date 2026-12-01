# Changelog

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
