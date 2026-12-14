# Suppressions, skips and tools escalate whichever tools a repository uses

Nov 30, 2026, rjwebb/bobnet#361.

The station escalates a weakened check whichever linter, type checker or test
runner the repository uses. An added `biome-ignore` or `eslint-disable`
comment (any form) in any file but Markdown escalates, and so does
`@ts-ignore`, `@ts-expect-error` or `@ts-nocheck` in a TypeScript file (`.ts`,
`.tsx`, `.mts`, `.cts`). In a test file, vitest's and Playwright's `.skip(`,
`.only(`, `.todo(`, `.fixme(`, `.skipIf(` and `.runIf(`, Jest's `xit(`,
`xtest(`, `xdescribe(`, `fit(` and `fdescribe(`, and `node:test`'s
`{ skip: … }`, `{ only: … }` and `{ todo: … }` options escalate. The lint,
type and test configuration that escalates includes `eslint.config.*`,
`.eslintrc*`, `jest.config.*` and a `package.json`'s `eslintConfig` and `jest`
fields, beside Biome's, vitest's, TypeScript's and Playwright's files.

A packet may name `tsc` for the station to run, and `vitest` or `jest` only
when the root `package.json` lists it in `dependencies` or `devDependencies`.
The session runs `vitest` and `tsc` through `pnpm exec`, and lints only
through the `lint` script.
