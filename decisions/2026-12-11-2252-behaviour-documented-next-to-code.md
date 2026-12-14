# Behaviour is documented next to the code

Dec 11, 2026, rjwebb/zymase#149.

README.md had grown to over 1,200 lines describing every behaviour of zymase,
so nearly every packet had to edit it: it was in Scope for 70 of 71 factory
packets, and 125 of 265 nearby pairs of packets built from the same `main`
conflicted on it, mostly in the Web UI's Bundles bullet (about 62 pairs) and
API route table (33). That kept bundles from being built in parallel.

Each behaviour is now written where it is implemented: what a subcommand does
and its options in its commander `--help` text in `bin/zymase.mjs`; how a
`zymase build` run goes in the module comment of `lib/build.mjs`; the station
config's fields on `DEFAULT_CONFIG` in `lib/factory.mjs`; drafting, revising,
checking and posting packets on the functions in `lib/packet-command.mjs` and
its helpers; each API route above its handler in `lib/ui-server.mjs`; and each
screen's behaviour on the component or function in `ui/src/` that implements
it. README.md keeps only what zymase is, installing, upgrading, requirements,
a pointer to `zymase --help` and the code comments, and how to develop it. A
change to a behaviour now edits the comment beside the code it changes, which
two unrelated changes rarely share.
