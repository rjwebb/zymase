# The station is its own package

Nov 30, 2026, rjwebb/bobnet#364.

The station is published as `@rjwebb/zymase`, with `factory` and `packet` as
its two binaries, so any repository can install it as a dev dependency instead
of copying bobnet's `scripts/`. It was extracted from bobnet with its history
(`git filter-repo`), and 0.1.0 is bobnet's station unchanged but for the
command names in its text (`factory`, not `pnpm factory`). The pnpm, Biome and
vitest assumptions it still carries are lifted later in this repository.
