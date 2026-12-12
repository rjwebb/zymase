# zymase

## Where behaviour is documented

Behaviour is documented next to the code that implements it, not in README.md
(DECISIONS.md, "Behaviour is documented next to the code"):

- Subcommands and their options: the commander descriptions and `--help` text
  in `bin/zymase.mjs`.
- How a `zymase build` run goes: the module comments of `lib/build.mjs` and
  `lib/factory.mjs`.
- The station config: the comments on `DEFAULT_CONFIG` and `loadConfig` in
  `lib/factory.mjs`.
- Drafting, revising, checking and posting packets: `lib/packet-command.mjs`
  and its helpers.
- The web app's API routes: the comment above each handler in
  `lib/ui-server.mjs`.
- The web app's screens: comments on the components and functions in
  `ui/src/`.

A change updates the comment or `--help` text next to the code it changes.

## README.md

README.md holds only what zymase is, installing, upgrading, requirements and
developing. Put `README.md` in a packet's Scope, or edit it, only when the
change alters one of those. A breaking change that needs upgrade steps alters
upgrading: it adds the steps to README.md's Upgrading section.

## DECISIONS.md

Design decisions go in DECISIONS.md.

There is no changelog: the git log and PR titles record changes.
A change does not add an entry to one, and a packet does not put one in its
Scope.
