// @ts-check
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  blockers,
  branchName,
  broadScopePaths,
  checkSandboxSettings,
  checkWriteRules,
  claimFrom,
  configFieldsChanged,
  decide,
  dependenciesChanged,
  diffFacts,
  earlierBranches,
  earlierWorktrees,
  escalatingChanges,
  escalatingScopePaths,
  escalatingSummary,
  evidence,
  HOME_CREDENTIALS,
  imageFileName,
  imagesNote,
  inScope,
  issueImages,
  loadConfig,
  localImagesNote,
  machineryScopePaths,
  OPTIONAL_SECTIONS,
  operatorStepsFrom,
  packetCommands,
  parseConfig,
  prCreateArgs,
  prTitle,
  publishCommand,
  READ_DENIALS,
  REQUIRED_SECTIONS,
  readDenials,
  readPacket,
  readRules,
  runnableTools,
  scopePaths,
  scopesOverlap,
  screenshotsWanted,
  scriptsChanged,
  sessionAllowedTools,
  sessionDeniedTools,
  sessionSettings,
  shellQuote,
  suppressedLint,
  weakenedTests,
  worktreeName,
} from "../lib/factory.mjs";
import { PACKAGE_MANAGERS } from "../lib/package-manager.mjs";
import { loadStationConfig } from "./station-config.mjs";

const pnpm = PACKAGE_MANAGERS.pnpm;
const SESSION_ALLOWED_TOOLS = sessionAllowedTools(pnpm);
const SESSION_DENIED_TOOLS = sessionDeniedTools(pnpm);
const defaultPnpmCacheDir = pnpm.defaultCacheDir;

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
/** A target repository's station config (test/station-config.mjs), read from .factory/config.json. */
const station = loadStationConfig();
/** The tools a packet may name in a repository whose root package.json depends on vitest. */
const withVitest = runnableTools(JSON.stringify({ devDependencies: { vitest: "^4" } }));

/** An issue body as GitHub's issue form writes it: `### <label>`, then the answer. */
function formBody(answers) {
  return Object.entries(answers)
    .map(([label, text]) => `### ${label}\n\n${text}`)
    .join("\n\n");
}

const complete = Object.fromEntries(REQUIRED_SECTIONS.map((name) => [name, `${name} text`]));

describe("task packet", () => {
  // test/fixtures/factory-issue-template.yml is a copy of the factory issue template a target
  // repository keeps at .github/ISSUE_TEMPLATE/factory.yml.
  it("lists the same sections as the issue template, in its order", () => {
    const template = readFileSync(
      path.join(repoRoot, "test/fixtures/factory-issue-template.yml"),
      "utf8",
    );
    const fields = template
      .split("  - type: textarea")
      .slice(1)
      .map((field) => ({
        label: /^ {6}label: (.+)$/m.exec(field)?.[1],
        required: /required: true/.test(field),
      }));
    expect(fields.map((f) => f.label)).toEqual([
      ...REQUIRED_SECTIONS.slice(0, -1),
      ...OPTIONAL_SECTIONS,
      "Found by",
    ]);
    expect(fields.filter((f) => f.required).map((f) => f.label)).toEqual(REQUIRED_SECTIONS);
  });

  it("reads an issue form's body", () => {
    const { packet, missing } = readPacket(formBody({ ...complete, "Blocked by": "#170" }));
    expect(missing).toEqual([]);
    expect(packet.Scope).toBe("Scope text");
    expect(packet["Blocked by"]).toBe("#170");
  });

  it("reads a hand-written body in the #1 format, and names what it lacks", () => {
    const body =
      "## What happens\n\nIt breaks.\n\n## Why\n\nA bug.\n\n## Suggested fix\n\nFix it.\n\n## Found by\n\nA test.";
    const { packet, missing } = readPacket(body);
    expect(packet["What happens"]).toBe("It breaks.");
    expect(missing).toEqual(["Scope", "Non-goals", "Reproduction", "Validation", "No-op rules"]);
  });

  it("counts an optional field left empty in the form as empty", () => {
    const { packet } = readPacket(formBody({ ...complete, "Blocked by": "_No response_" }));
    expect(packet["Blocked by"]).toBe("");
    expect(readPacket(formBody({ ...complete, Scope: "_No response_" })).missing).toEqual([
      "Scope",
    ]);
  });

  it("names a section that appears twice, and keeps its first copy", () => {
    const body = `${formBody(complete)}\n\n## Scope\n\n- \`**/\``;
    const { packet, repeated } = readPacket(body);
    expect(repeated).toEqual(["Scope"]);
    expect(packet.Scope).toBe("Scope text");
    expect(readPacket(formBody(complete)).repeated).toEqual([]);
  });

  it("reads no heading inside a fenced code block", () => {
    const body = formBody({
      ...complete,
      "Found by": "A test.\n\n```md\n## Scope\n\n- `**/`\n```\n\nThe end.",
    });
    const { packet, repeated } = readPacket(body);
    expect(repeated).toEqual([]);
    expect(packet.Scope).toBe("Scope text");
    expect(packet["Found by"]).toBe("A test.\n\n```md\n## Scope\n\n- `**/`\n```\n\nThe end.");
    const tildes = formBody({ ...complete, "Found by": "~~~\n### Scope\n~~~" });
    expect(readPacket(tildes).repeated).toEqual([]);
  });
});

describe("blockers", () => {
  it("finds issue numbers and this repository's issue links", () => {
    expect(
      blockers("#170\n- #12, and https://github.com/acme/widgets/issues/9", "acme/widgets"),
    ).toEqual([9, 12, 170]);
    expect(blockers("see PR acme/other#3 or a colour #fff", "acme/widgets")).toEqual([]);
  });

  it("reads issue links in the repository it is given, and only that one", () => {
    const text =
      "https://github.com/acme/widgets.js/issues/4, https://github.com/acme/widgets/issues/5 and https://github.com/acme/widgetsxjs/issues/6";
    expect(blockers(text, "acme/widgets.js")).toEqual([4]);
    expect(blockers(text, "acme/widgets")).toEqual([5]);
  });
});

describe("station config", () => {
  const empty = loadConfig(mkdtempSync(path.join(tmpdir(), "zymase-empty-")));

  it("applies the generic defaults alone when .factory/config.json is missing", () => {
    expect(escalatingChanges(["wrangler.toml", ".factory/config.json"], { config: empty })).toEqual(
      [{ kind: "station config", files: [".factory/config.json"] }],
    );
    expect(
      escalatingChanges(["accounts/migrations/0001_x.sql", "scripts/x.mjs", "e2e/setup/a.ts"], {
        config: empty,
      }),
    ).toEqual([]);
    expect(escalatingChanges([".github/workflows/ci.yml"], { config: empty })).toEqual([
      { kind: "CI", files: [".github/workflows/ci.yml"] },
    ]);
    const { run, skipped } = packetCommands(
      "`pnpm e2e --project x`, `pnpm register-client socrates`",
      empty,
    );
    expect(run).toEqual([]);
    expect(skipped.map((s) => s.why)).not.toContain("a browser test: CI's e2e job runs it");
    expect(readDenials(empty).join(" ")).not.toContain(".dev.vars");
    expect(readDenials(empty)).toEqual(READ_DENIALS);
    const settings = JSON.parse(
      checkSandboxSettings({ home: "/h", repoRoot: "/r", scratch: "/s", config: empty }),
    );
    expect(settings.filesystem.denyRead.join(" ")).not.toContain(".dev.vars");
    expect(settings.filesystem.denyRead).toContain("/r/**/.env");
    expect(
      checkWriteRules({ name: "config", worktree: "/w", scratch: "/s", config: empty }),
    ).toEqual({ allowWrite: ["/w", "/s"], denyWrite: ["/w/.git", "/w/.claude"] });
    expect(machineryScopePaths(["scripts/", ".github/", ".factory"], empty)).toEqual([
      ".github/",
      ".factory",
    ]);
    expect(empty.operatorSteps).toBeNull();
    expect(empty.screenshots).toBeNull();
    expect(empty.rulesText).toBe("");
  });

  it("reads a screenshots command, with and without its mach lookups", () => {
    const shots = { paths: ["ui/src/", "apps/*/src/**/*.tsx"], args: ["run", "screenshots"] };
    expect(parseConfig(JSON.stringify({ screenshots: shots })).screenshots).toEqual({
      ...shots,
      allowMachLookup: [],
    });
    const withLookups = { ...shots, allowMachLookup: ["com.apple.windowserver*"] };
    expect(parseConfig(JSON.stringify({ screenshots: withLookups })).screenshots).toEqual(
      withLookups,
    );
    expect(parseConfig(JSON.stringify({ screenshots: null })).screenshots).toBeNull();
    expect(parseConfig("{}").screenshots).toBeNull();
  });

  it("refuses a malformed screenshots field, naming it", () => {
    const parse = (/** @type {unknown} */ screenshots) => () =>
      parseConfig(JSON.stringify({ screenshots }));
    const ok = { paths: ["ui/src/"], args: ["run", "screenshots"] };
    const shape = "screenshots must be { paths, args, allowMachLookup? }";
    expect(parse("pnpm screenshots")).toThrow(shape);
    expect(parse([ok])).toThrow(shape);
    expect(parse({ ...ok, extra: 1 })).toThrow(shape);
    const paths =
      "screenshots.paths must be a non-empty array of repository-relative paths or globs";
    expect(parse({ ...ok, paths: [] })).toThrow(paths);
    expect(parse({ ...ok, paths: "ui/src/" })).toThrow(paths);
    expect(parse({ ...ok, paths: ["/abs/ui"] })).toThrow(paths);
    expect(parse({ ...ok, paths: ["../ui"] })).toThrow(paths);
    expect(parse({ ...ok, paths: [""] })).toThrow(paths);
    expect(parse({ args: ok.args })).toThrow(paths);
    const args =
      "screenshots.args must be a non-empty array of strings, the words after the package manager's binary";
    expect(parse({ ...ok, args: [] })).toThrow(args);
    expect(parse({ ...ok, args: "run screenshots" })).toThrow(args);
    expect(parse({ paths: ok.paths })).toThrow(args);
    const lookups = "screenshots.allowMachLookup must be an array of mach service names";
    expect(parse({ ...ok, allowMachLookup: "com.apple.x" })).toThrow(lookups);
    expect(parse({ ...ok, allowMachLookup: [""] })).toThrow(lookups);
    expect(parse({ ...ok, allowMachLookup: [3] })).toThrow(lookups);
  });

  it("refuses a configured check named screenshots", () => {
    expect(() =>
      parseConfig(JSON.stringify({ checks: [{ name: "screenshots", args: ["run", "x"] }] })),
    ).toThrow(`checks[0].name "screenshots" is one of the station's own checks`);
  });

  it("gives the checks' sandbox no mach lookups, even with a screenshots command", () => {
    const config = parseConfig(
      JSON.stringify({
        screenshots: {
          paths: ["ui/src/"],
          args: ["run", "screenshots"],
          allowMachLookup: ["com.apple.windowserver*"],
        },
      }),
    );
    const settings = JSON.parse(
      checkSandboxSettings({ home: "/h", repoRoot: "/r", scratch: "/s", config }),
    );
    expect(settings.network).toEqual({
      allowedDomains: [],
      deniedDomains: [],
      allowLocalBinding: true,
    });
    expect(JSON.stringify(settings)).not.toContain("allowMachLookup");
  });

  it("reads a repository's config: its checks, skipped commands, operator steps and rules", () => {
    expect(station.checks).toEqual([
      { name: "config", args: ["run", "check-config", "--allow-operator-steps"], readOnly: true },
    ]);
    expect(station.skipCommands.map((s) => s.command)).toEqual(["e2e", "register-client"]);
    expect(station.operatorSteps).toEqual({
      cmd: "node",
      args: ["scripts/check-config.mjs", "--json"],
    });
    expect(station.rules).toBe(".factory/rules.md");
    expect(station.rulesText).toContain("`pnpm register-client`");
    expect(station.rulesText).toContain("Chromium cannot launch here");
    expect(machineryScopePaths(["scripts/", ".github/", "accounts/"], station)).toEqual([
      "scripts/",
      ".github/",
    ]);
  });

  it("escalates a change to the station's config or rules file", () => {
    expect(
      escalatingChanges([".factory/config.json", ".factory/rules.md"], { config: station }),
    ).toEqual([{ kind: "station config", files: [".factory/config.json", ".factory/rules.md"] }]);
  });
});

describe("screenshotsWanted", () => {
  const config = parseConfig(
    JSON.stringify({
      screenshots: { paths: ["ui/src/", "apps/*/src/**/*.tsx"], args: ["run", "screenshots"] },
    }),
  );

  it("is false without a screenshots command", () => {
    expect(screenshotsWanted(["ui/src/App.tsx"], parseConfig("{}"))).toBe(false);
  });

  it("is true when a changed file is under one of its paths", () => {
    expect(screenshotsWanted(["lib/build.mjs", "ui/src/App.tsx"], config)).toBe(true);
  });

  it("is false when no changed file matches", () => {
    expect(screenshotsWanted(["lib/build.mjs", "ui/index.html"], config)).toBe(false);
    expect(screenshotsWanted([], config)).toBe(false);
  });

  it("matches a glob path", () => {
    expect(screenshotsWanted(["apps/shop/src/pages/Cart.tsx"], config)).toBe(true);
    expect(screenshotsWanted(["apps/shop/src/pages/cart.ts"], config)).toBe(false);
  });
});

describe("escalatingScopePaths", () => {
  it("groups the Scope paths the station's rules always escalate on by kind", () => {
    expect(
      escalatingScopePaths([
        ".gitignore",
        "CLAUDE.md",
        "tsconfig.base.json",
        "pnpm-lock.yaml",
        ".npmrc",
        "lib/a.mjs",
        "packages/x/package.json",
      ]),
    ).toEqual([
      { kind: "station or agent settings", paths: ["CLAUDE.md"] },
      {
        kind: "lint, type or test configuration",
        paths: [".gitignore", "tsconfig.base.json", ".npmrc"],
      },
      { kind: "dependencies", paths: ["pnpm-lock.yaml"] },
      { kind: "package.json", paths: ["packages/x/package.json"] },
    ]);
    expect(escalatingScopePaths(["lib/a.mjs", "test/a.test.mjs"])).toEqual([]);
  });

  it("uses the repository's config and package manager", () => {
    expect(escalatingScopePaths(["gateway/apps.json", "lib/a.mjs"], station)).toEqual([
      { kind: "app registry", paths: ["gateway/apps.json"] },
    ]);
    expect(escalatingScopePaths([".factory/rules.md"], station)).toEqual([
      { kind: "station config", paths: [".factory/rules.md"] },
    ]);
    const npm = { ...PACKAGE_MANAGERS.pnpm, lockfile: "package-lock.json", configFiles: [] };
    expect(escalatingScopePaths(["package-lock.json", "pnpm-lock.yaml"], undefined, npm)).toEqual([
      { kind: "dependencies", paths: ["package-lock.json"] },
    ]);
  });

  it("leaves out the paths machineryScopePaths reports", () => {
    expect(escalatingScopePaths([".github/**", "scripts/", ".claude/"], station)).toEqual([]);
    expect(escalatingScopePaths([".github/workflows/ci.yml"])).toEqual([
      { kind: "CI", paths: [".github/workflows/ci.yml"] },
    ]);
  });
});

describe("escalatingSummary", () => {
  it("names each kind with its files, from the station's rules", () => {
    const summary = escalatingSummary();
    expect(summary).toContain("lint, type or test configuration (`biome.json`, `.gitignore`");
    expect(summary).toContain("`pnpm-workspace.yaml`, `.npmrc`)");
    expect(summary).toContain("station or agent settings (`.claude/`, `CLAUDE.md`, `.mcp.json`)");
    expect(summary).toContain("dependencies (`pnpm-lock.yaml`)");
    expect(summary).toContain("a `package.json` whose scripts");
    expect(escalatingSummary(station)).toContain(
      "app registry (`gateway/apps.json`, `apps/*/app.json`)",
    );
    expect(escalatingSummary(station)).toContain(
      "station or agent settings (`scripts/`, `.claude/`, `CLAUDE.md`, `.mcp.json`)",
    );
  });
});

describe("branch name", () => {
  it("is factory/<n>-<slug>, a prefix no person's branch uses", () => {
    expect(branchName({ number: 192, title: "Public pages show a visitor as signed out" })).toBe(
      "factory/192-public-pages-show-a-visitor-as",
    );
    expect(branchName({ number: 1, title: "Sign-in page shows INVALID_TOKEN!" })).toBe(
      "factory/1-sign-in-page-shows-invalid-token",
    );
  });

  it("carries the bundle ID's first 8 hex characters after the issue number", () => {
    expect(
      branchName(
        { number: 12, title: "Dead links show a raw code" },
        "1a2b3c4d-0000-4000-8000-000000000000",
      ),
    ).toBe("factory/12-1a2b3c4d-dead-links-show-a-raw-code");
  });
});

describe("worktree name", () => {
  it("is factory-<n>-<id8> with a bundle, and factory-<n> without", () => {
    expect(worktreeName(12, "1A2B3C4D-0000-4000-8000-000000000000")).toBe("factory-12-1a2b3c4d");
    expect(worktreeName(12, null)).toBe("factory-12");
  });

  it("finds this issue's worktrees from before and after the ID, and no other issue's", () => {
    expect(
      earlierWorktrees(12, [
        "factory-12",
        "factory-12-1a2b3c4d",
        "factory-123",
        "factory-1-2",
        "factory-120-1a2b3c4d",
        "other",
      ]),
    ).toEqual(["factory-12", "factory-12-1a2b3c4d"]);
  });
});

describe("earlier branches", () => {
  it("finds this issue's factory/ branches and no other issue's", () => {
    expect(
      earlierBranches(267, ["factory/267-a", "factory/2670-c", "factory/26-d", "main"]),
    ).toEqual(["factory/267-a"]);
  });

  it("finds branches named before and after the bundle ID", () => {
    expect(
      earlierBranches(12, [
        "factory/12-dead-links",
        "factory/12-1a2b3c4d-dead-links",
        "factory/120-1a2b3c4d-dead-links",
      ]),
    ).toEqual(["factory/12-dead-links", "factory/12-1a2b3c4d-dead-links"]);
  });

  it("leaves a person's feat/, fix/ and refactor/ branches for the same issue alone", () => {
    expect(
      earlierBranches(7, [
        "  factory/7-x  ",
        "",
        "feat/7-y",
        "fix/7-z",
        "refactor/7-w",
        "factory/7",
      ]),
    ).toEqual(["factory/7-x"]);
  });
});

describe("escalating changes", () => {
  it("picks out deploy config, migrations, the registry and CI, but not specs or tests", () => {
    const files = [
      "accounts/src/app.ts",
      "accounts/API.md",
      "apps/summon/API.md",
      "e2e/HARNESS.md",
      "e2e/tests/core/accounts-pages.spec.ts",
      "gateway/wrangler.toml",
      "accounts/migrations/0007_x.sql",
      "apps/summon/app.json",
      "gateway/apps.json",
      ".github/workflows/ci.yml",
      "README.md",
      "e2e/tests/summon/chat.spec.ts",
    ];
    expect(escalatingChanges(files, { config: station })).toEqual([
      { kind: "deploy config", files: ["gateway/wrangler.toml"] },
      { kind: "migration", files: ["accounts/migrations/0007_x.sql"] },
      { kind: "app registry", files: ["apps/summon/app.json", "gateway/apps.json"] },
      { kind: "CI", files: [".github/workflows/ci.yml"] },
    ]);
    expect(
      escalatingChanges(["accounts/src/app.ts", "accounts/API.md", "e2e/HARNESS.md", "README.md"], {
        config: station,
      }),
    ).toEqual([]);
  });

  it("picks out the station's scripts, agent settings, check configuration and test harness", () => {
    const files = [
      "scripts/factory.mjs",
      "scripts/self-hosted-runner/provision.sh",
      ".claude/settings.json",
      "apps/summon/.claude/settings.local.json",
      "CLAUDE.md",
      "biome.json",
      ".gitignore",
      "apps/summon/.gitignore",
      "vitest.config.ts",
      "apps/summon/vitest.config.ts",
      "tsconfig.base.json",
      "apps/summon/tsconfig.json",
      "e2e/playwright.config.ts",
      ".nvmrc",
      "pnpm-workspace.yaml",
      "test-support/upstream.mjs",
      "e2e/setup/global.ts",
      "apps/summon/src/app.ts",
      "apps/summon/src/app.test.ts",
    ];
    expect(escalatingChanges(files, { config: station })).toEqual([
      {
        kind: "station or agent settings",
        files: [
          "scripts/factory.mjs",
          "scripts/self-hosted-runner/provision.sh",
          ".claude/settings.json",
          "apps/summon/.claude/settings.local.json",
          "CLAUDE.md",
        ],
      },
      { kind: "test harness", files: ["test-support/upstream.mjs", "e2e/setup/global.ts"] },
      {
        kind: "lint, type or test configuration",
        files: [
          "biome.json",
          ".gitignore",
          "apps/summon/.gitignore",
          "vitest.config.ts",
          "apps/summon/vitest.config.ts",
          "tsconfig.base.json",
          "apps/summon/tsconfig.json",
          "e2e/playwright.config.ts",
          ".nvmrc",
          "pnpm-workspace.yaml",
        ],
      },
    ]);
  });

  it("picks out package.json files whose scripts changed, and the tests a branch weakens", () => {
    expect(escalatingChanges(["package.json"], { scriptsChanged: () => true })).toEqual([
      { kind: "package scripts", files: ["package.json"] },
    ]);
    expect(escalatingChanges(["package.json"], { scriptsChanged: () => false })).toEqual([]);
    expect(
      escalatingChanges(["a.ts"], {
        weakened: ["deletes a.test.ts", 'adds "it.skip(" to b.test.ts'],
      }),
    ).toEqual([
      { kind: "the tests", files: ["deletes a.test.ts", 'adds "it.skip(" to b.test.ts'] },
    ]);
  });

  it("picks out the lockfile and package.json files whose dependencies changed", () => {
    expect(escalatingChanges(["pnpm-lock.yaml", "README.md"])).toEqual([
      { kind: "dependencies", files: ["pnpm-lock.yaml"] },
    ]);
    expect(escalatingChanges(["e2e/package.json"], { dependenciesChanged: () => true })).toEqual([
      { kind: "dependencies", files: ["e2e/package.json"] },
    ]);
    expect(escalatingChanges(["e2e/package.json"], { dependenciesChanged: () => false })).toEqual(
      [],
    );
    expect(escalatingChanges(["e2e/package.json"])).toEqual([]);
  });

  it("picks out ESLint and Jest configuration files", () => {
    const files = [
      "eslint.config.js",
      "apps/x/eslint.config.mjs",
      ".eslintrc.json",
      ".eslintrc",
      "jest.config.ts",
      "apps/x/src/eslint.ts",
    ];
    expect(escalatingChanges(files)).toEqual([
      {
        kind: "lint, type or test configuration",
        files: [
          "eslint.config.js",
          "apps/x/eslint.config.mjs",
          ".eslintrc.json",
          ".eslintrc",
          "jest.config.ts",
        ],
      },
    ]);
  });

  it("picks out package.json files whose eslintConfig or jest field changed", () => {
    const pkg = (fields) => JSON.stringify({ name: "x", ...fields }, null, 2);
    const changed = (before, after) => (/** @type {string} */ _f) =>
      configFieldsChanged(before, after);
    expect(
      escalatingChanges(["package.json"], {
        configChanged: changed(pkg({}), pkg({ eslintConfig: { rules: {} } })),
      }),
    ).toEqual([{ kind: "lint, type or test configuration", files: ["package.json"] }]);
    expect(
      escalatingChanges(["apps/x/package.json"], {
        configChanged: changed(pkg({ jest: { bail: 1 } }), pkg({ jest: { bail: 0 } })),
      }),
    ).toEqual([{ kind: "lint, type or test configuration", files: ["apps/x/package.json"] }]);
    expect(
      escalatingChanges(["package.json"], {
        configChanged: changed(pkg({ version: "1.0.0" }), pkg({ version: "1.0.1", private: true })),
      }),
    ).toEqual([]);
  });
});

describe("dependencies changed", () => {
  const pkg = (fields) => JSON.stringify({ name: "@acme/e2e", ...fields }, null, 2);

  it("is true when a dependency is added or its version changes", () => {
    const before = pkg({ devDependencies: { vitest: "^3.0.0" } });
    expect(
      dependenciesChanged(
        before,
        pkg({ devDependencies: { vitest: "^3.0.0", "is-number": "^7" } }),
      ),
    ).toBe(true);
    expect(dependenciesChanged(before, pkg({ devDependencies: { vitest: "^3.1.0" } }))).toBe(true);
  });

  it("is false when only other fields change", () => {
    const deps = { dependencies: { hono: "^4" } };
    expect(
      dependenciesChanged(
        JSON.stringify({ ...deps, scripts: { test: "vitest" } }),
        JSON.stringify({ ...deps, scripts: { test: "vitest run", lint: "biome" } }, null, 2),
      ),
    ).toBe(false);
  });

  it("counts an added or deleted file only when it has dependency fields", () => {
    expect(dependenciesChanged(null, pkg({ dependencies: { hono: "^4" } }))).toBe(true);
    expect(dependenciesChanged(pkg({ peerDependencies: { react: "^19" } }), null)).toBe(true);
    expect(dependenciesChanged(null, pkg({ scripts: { test: "vitest" } }))).toBe(false);
  });

  it("is true when a version is not valid JSON", () => {
    expect(dependenciesChanged(pkg({}), "{ not json")).toBe(true);
  });

  it("is true when the pnpm field, which allows install scripts, changes", () => {
    expect(
      dependenciesChanged(
        pkg({ pnpm: { onlyBuiltDependencies: ["esbuild"] } }),
        pkg({ pnpm: { onlyBuiltDependencies: ["esbuild", "evil"] } }),
      ),
    ).toBe(true);
  });
});

describe("scripts changed", () => {
  const pkg = (fields) => JSON.stringify({ name: "widgets", ...fields }, null, 2);

  it("is true when a script or bin entry is added, removed or changed", () => {
    const before = pkg({ scripts: { test: "vitest run", lint: "biome check" } });
    expect(scriptsChanged(before, pkg({ scripts: { test: "echo ok", lint: "biome check" } }))).toBe(
      true,
    );
    expect(scriptsChanged(before, pkg({ scripts: { test: "vitest run" } }))).toBe(true);
    expect(scriptsChanged(pkg({}), pkg({ bin: { x: "x.mjs" } }))).toBe(true);
  });

  it("is false when only key order, formatting or other fields change", () => {
    expect(
      scriptsChanged(
        JSON.stringify({ scripts: { a: "1", b: "2" }, devDependencies: {} }),
        pkg({ scripts: { b: "2", a: "1" }, devDependencies: { vitest: "^3" } }),
      ),
    ).toBe(false);
  });
});

describe("weakened tests", () => {
  it("finds deleted test files and added skips, focuses and postponements", () => {
    const diff = [
      "diff --git a/accounts/test/app.test.ts b/accounts/test/app.test.ts",
      "deleted file mode 100644",
      "--- a/accounts/test/app.test.ts",
      "+++ /dev/null",
      "@@ -1,3 +0,0 @@",
      "-it('works', () => {});",
      "diff --git a/gateway/test/chat.test.ts b/gateway/test/chat.test.ts",
      "--- a/gateway/test/chat.test.ts",
      "+++ b/gateway/test/chat.test.ts",
      "@@ -4,0 +5,4 @@",
      "+  it.skip('streams', async () => {",
      "+  describe.only('chat', () => {",
      "+  xit('caps', () => {});",
      "+  it('still runs', () => {});",
      "diff --git a/gateway/src/chat.ts b/gateway/src/chat.ts",
      "--- a/gateway/src/chat.ts",
      "+++ b/gateway/src/chat.ts",
      "@@ -1,0 +2 @@",
      "+const skip = list.skip(1);",
      "diff --git a/e2e/tests/summon/a.spec.ts b/e2e/tests/summon/a.spec.ts",
      "--- a/e2e/tests/summon/a.spec.ts",
      "+++ b/e2e/tests/summon/a.spec.ts",
      "@@ -1,0 +2 @@",
      "+test.fixme('signs in', async () => {});",
    ].join("\n");
    expect(weakenedTests(diffFacts(diff))).toEqual([
      "deletes accounts/test/app.test.ts",
      `adds ${JSON.stringify("it.skip('streams', async () => {")} to gateway/test/chat.test.ts`,
      `adds ${JSON.stringify("describe.only('chat', () => {")} to gateway/test/chat.test.ts`,
      `adds ${JSON.stringify("xit('caps', () => {});")} to gateway/test/chat.test.ts`,
      `adds ${JSON.stringify("test.fixme('signs in', async () => {});")} to e2e/tests/summon/a.spec.ts`,
    ]);
  });

  it("finds nothing in a branch that only adds tests and code", () => {
    const diff = [
      "diff --git a/x.test.ts b/x.test.ts",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/x.test.ts",
      "@@ -0,0 +1 @@",
      "+it('runs', () => {});",
    ].join("\n");
    expect(weakenedTests(diffFacts(diff))).toEqual([]);
  });

  it("finds node:test's skip, only and todo options and Jest's focused describe", () => {
    const diff = [
      "diff --git a/src/a.test.ts b/src/a.test.ts",
      "--- a/src/a.test.ts",
      "+++ b/src/a.test.ts",
      "@@ -1,0 +2,5 @@",
      "+test('x', { skip: true }, () => {});",
      "+test('y', { only: true }, () => {});",
      "+test('z', { todo: 'later' }, () => {});",
      "+fdescribe('w', () => {});",
      "+test('v', { timeout: 10 }, () => {});",
    ].join("\n");
    expect(weakenedTests(diffFacts(diff))).toEqual([
      `adds ${JSON.stringify("test('x', { skip: true }, () => {});")} to src/a.test.ts`,
      `adds ${JSON.stringify("test('y', { only: true }, () => {});")} to src/a.test.ts`,
      `adds ${JSON.stringify("test('z', { todo: 'later' }, () => {});")} to src/a.test.ts`,
      `adds ${JSON.stringify("fdescribe('w', () => {});")} to src/a.test.ts`,
    ]);
  });
});

describe("lint suppressions", () => {
  it("finds added biome-ignore comments outside Markdown, and escalates them", () => {
    const diff = [
      "diff --git a/accounts/src/app.ts b/accounts/src/app.ts",
      "--- a/accounts/src/app.ts",
      "+++ b/accounts/src/app.ts",
      "@@ -1,0 +2,2 @@",
      "+// biome-ignore lint/suspicious/noExplicitAny: the library's type",
      "+const x: any = 1;",
      "diff --git a/README.md b/README.md",
      "--- a/README.md",
      "+++ b/README.md",
      "@@ -1,0 +2 @@",
      "+A `biome-ignore` comment escalates the run.",
    ].join("\n");
    const suppressed = suppressedLint(diffFacts(diff));
    expect(suppressed).toEqual([
      `adds ${JSON.stringify("// biome-ignore lint/suspicious/noExplicitAny: the library's type")} to accounts/src/app.ts`,
    ]);
    expect(escalatingChanges(["accounts/src/app.ts"], { suppressed })).toEqual([
      { kind: "lint suppressions", files: suppressed },
    ]);
  });

  it("finds eslint-disable outside Markdown, and @ts- suppressions in TypeScript files only", () => {
    const added = [
      { file: "src/a.js", line: "// eslint-disable-next-line no-console" },
      { file: "src/b.ts", line: "/* eslint-disable */" },
      { file: "src/c.ts", line: "// @ts-ignore" },
      { file: "src/d.tsx", line: "// @ts-expect-error" },
      { file: "src/e.mts", line: "// @ts-nocheck" },
      { file: "src/f.cts", line: "// @ts-ignore" },
      { file: "README.md", line: "An `eslint-disable` or `@ts-expect-error` comment escalates." },
      { file: "src/g.js", line: "// @ts-expect-error" },
    ];
    expect(suppressedLint({ added })).toEqual(
      added.slice(0, 6).map(({ file, line }) => `adds ${JSON.stringify(line)} to ${file}`),
    );
  });

  it("finds only comments that start with the directive, not prose or strings that mention it", () => {
    const mentions = [
      {
        file: "lib/build.mjs",
        line: " *      - lint (suppressedLint()): an added `biome-ignore` or `eslint-disable`",
      },
      {
        file: "lib/build.mjs",
        line: '- Never loosen, skip or delete a test to make it pass, and never add a lint or type-check suppression: no \\`biome-ignore\\`, no \\`eslint-disable\\` in any form, and no \\`@ts-ignore\\`, \\`@ts-expect-error\\` or \\`@ts-nocheck\\`. When the fix changes behaviour a spec records, update the spec and the tests that check that behaviour, in the same commit as the code; say in "uncertainty" which spec sections you changed.',
      },
      { file: "src/x.ts", line: " * Never add a `@ts-ignore` comment." },
      { file: "src/y.ts", line: 'const msg = "// eslint-disable is not allowed";' },
    ];
    expect(suppressedLint({ added: mentions })).toEqual([]);

    const directives = [
      { file: "src/h.js", line: "foo(); // eslint-disable-line no-console" },
      { file: "src/i.tsx", line: "{/* biome-ignore lint/a11y/useAltText: decorative */}" },
      { file: "src/j.ts", line: "/** @ts-expect-error */" },
      { file: "src/k.js", line: "// biome-ignore-all lint: generated" },
    ];
    expect(suppressedLint({ added: [...mentions, ...directives] })).toEqual(
      directives.map(({ file, line }) => `adds ${JSON.stringify(line)} to ${file}`),
    );
  });
});

describe("session tools", () => {
  it("let the session add packages and keep the denials", () => {
    expect(SESSION_ALLOWED_TOOLS).toEqual(
      expect.arrayContaining(["Bash(pnpm add:*)", "Bash(pnpm install:*)", "Bash(pnpm remove:*)"]),
    );
    expect(SESSION_ALLOWED_TOOLS.some((t) => /npx|dlx/.test(t))).toBe(false);
    expect(SESSION_DENIED_TOOLS).toEqual([
      "Bash(git push:*)",
      "Bash(gh:*)",
      "Bash(pnpm dlx:*)",
      "Bash(npx:*)",
      "Edit(./.claude/**)",
      "Write(./.claude/**)",
      "WebFetch",
      "WebSearch",
    ]);
  });

  it("let the session run node", () => {
    expect(SESSION_ALLOWED_TOOLS).toContain("Bash(node:*)");
  });

  it("let the session run python3 and python", () => {
    expect(SESSION_ALLOWED_TOOLS).toContain("Bash(python3:*)");
    expect(SESSION_ALLOWED_TOOLS).toContain("Bash(python:*)");
  });

  it("let Edit and Write reach the worktree only, and pnpm run no arbitrary binary", () => {
    expect(SESSION_ALLOWED_TOOLS.filter((t) => /^(Edit|Write)\b/.test(t))).toEqual([
      "Edit(./**)",
      "Write(./**)",
    ]);
    expect(SESSION_ALLOWED_TOOLS).not.toContain("Bash(pnpm exec:*)");
    expect(SESSION_ALLOWED_TOOLS).not.toContain("Bash(pnpm --filter:*)");
    for (const rule of SESSION_ALLOWED_TOOLS.filter((t) => /exec/.test(t)))
      expect(rule, rule).toMatch(/ exec (vitest|tsc):\*\)$/);
  });

  it("run lint only through the lint script, naming no linter", () => {
    expect(SESSION_ALLOWED_TOOLS.filter((t) => /biome/.test(t))).toEqual([]);
  });

  it("let the session delete and rename tracked files", () => {
    expect(SESSION_ALLOWED_TOOLS).toEqual(
      expect.arrayContaining(["Bash(git rm:*)", "Bash(git mv:*)"]),
    );
    const removesOrRewrites =
      /^Bash\((rm|unlink|git clean|git reset|git push|gh|git checkout|git restore|git rebase)\b/;
    expect(SESSION_ALLOWED_TOOLS.filter((t) => removesOrRewrites.test(t))).toEqual([]);
    expect(SESSION_DENIED_TOOLS).toEqual(
      expect.arrayContaining(["Bash(git push:*)", "Bash(gh:*)"]),
    );
  });

  it("let the session read its worktree and the images directory, but no secrets", () => {
    expect(SESSION_ALLOWED_TOOLS.filter((t) => ["Read", "Glob", "Grep"].includes(t))).toEqual([]);
    expect(SESSION_ALLOWED_TOOLS.filter((t) => /^(Read|Glob|Grep)\b/.test(t))).toEqual([]);
    expect(readRules()).toEqual(["Read(./**)", "Glob(./**)", "Grep(./**)"]);
    expect(readRules(["/repo/.factory/runs/301-x/images"])).toEqual([
      "Read(./**)",
      "Glob(./**)",
      "Grep(./**)",
      "Read(//repo/.factory/runs/301-x/images/**)",
      "Glob(//repo/.factory/runs/301-x/images/**)",
      "Grep(//repo/.factory/runs/301-x/images/**)",
    ]);
    expect(readDenials(station).slice(0, 7)).toEqual([
      "Read(**/.env)",
      "Read(**/.env.local)",
      "Read(**/.env.production)",
      "Read(./.dev.vars)",
      "Read(**/.dev.vars)",
      "Read(./.certs/**)",
      "Read(./e2e/.state/**)",
    ]);
    expect(readDenials(station)).toContain("Read(./.factory/log/**)");
    for (const p of HOME_CREDENTIALS) {
      expect(readDenials(station)).toContain(`Read(~/${p})`);
      expect(readDenials(station)).toContain(`Read(~/${p}/**)`);
    }
    expect(HOME_CREDENTIALS).toEqual(
      expect.arrayContaining([
        ".ssh",
        ".config/gh",
        "Library/Preferences/.wrangler",
        ".claude",
        ".codex",
      ]),
    );
  });

  it("turn the sandbox on, exempt no command, and open it to the npm registry and pnpm's store and cache", () => {
    const settings = JSON.parse(
      sessionSettings({ storeDir: "/h/Library/pnpm/store", cacheDir: "/h/Library/Caches/pnpm" }),
    );
    expect(settings).toEqual({
      disableAllHooks: true,
      enableAllProjectMcpServers: false,
      sandbox: {
        enabled: true,
        allowUnsandboxedCommands: false,
        excludedCommands: [],
        network: { allowedDomains: ["registry.npmjs.org"], allowLocalBinding: true },
        filesystem: { allowWrite: ["/h/Library/pnpm/store", "/h/Library/Caches/pnpm"] },
      },
    });
  });

  it("give the station's checks no network, writes to their scratch directory only, and no credentials", () => {
    const settings = JSON.parse(
      checkSandboxSettings({
        home: "/h",
        repoRoot: "/r",
        scratch: "/r/.factory/runs/7-x/sandbox",
        config: station,
      }),
    );
    expect(settings.network).toEqual({
      allowedDomains: [],
      deniedDomains: [],
      allowLocalBinding: true,
    });
    expect(settings.filesystem.allowWrite).toEqual(["/r/.factory/runs/7-x/sandbox"]);
    expect(settings.filesystem.denyWrite).toEqual([]);
    expect(settings.filesystem.denyRead).toEqual(
      expect.arrayContaining([
        "/h/.ssh",
        "/h/.config/gh",
        "/h/Library/Preferences/.wrangler",
        "/h/.claude",
        "/r/.certs",
        "/r/e2e/.state",
        "/r/.dev.vars",
        "/r/**/.dev.vars",
        "/r/**/.env",
      ]),
    );
    expect(settings.filesystem.denyRead).toContain("/r/.factory/log");
  });

  it("let lint and the other read-only checks write nothing outside their scratch directory", () => {
    const where = { worktree: "/w", scratch: "/s", config: station };
    for (const name of ["lint", "config", "operator-steps"])
      expect(checkWriteRules({ name, ...where }), name).toEqual({
        allowWrite: ["/s"],
        denyWrite: [],
      });
  });

  it("let tests and typecheck write build output in the worktree, but not .git or .claude, nor pnpm's store", () => {
    for (const name of ["test", "typecheck", "reproduction-1"])
      expect(checkWriteRules({ name, worktree: "/w", scratch: "/s" }), name).toEqual({
        allowWrite: ["/w", "/s"],
        denyWrite: ["/w/.git", "/w/.claude"],
      });
  });

  it("fall back to pnpm's default cache directory for the platform", () => {
    expect(defaultPnpmCacheDir({ platform: "darwin", home: "/h", env: {} })).toBe(
      "/h/Library/Caches/pnpm",
    );
    expect(defaultPnpmCacheDir({ platform: "linux", home: "/h", env: {} })).toBe("/h/.cache/pnpm");
    expect(
      defaultPnpmCacheDir({ platform: "linux", home: "/h", env: { XDG_CACHE_HOME: "/x" } }),
    ).toBe("/x/pnpm");
  });
});

describe("scope", () => {
  it("reads the paths in backticks and leaves out code and routes", () => {
    const text = [
      '- `accounts/src/app.ts` (the `app.all("/api/auth/*")` handler only)',
      '- `README.md`, "Factory runs" only; `GET /sign-in`; `disabledPaths`',
      "- `e2e/tests/research-together/` and `./scripts/lib/*.mjs`",
      "- `accounts/src/app.ts` again; `CreateNodeRequestSchema.prompt`",
    ].join("\n");
    expect(scopePaths(text)).toEqual([
      "accounts/src/app.ts",
      "README.md",
      "e2e/tests/research-together/",
      "scripts/lib/*.mjs",
    ]);
    expect(scopePaths("The sign-in page.")).toEqual([]);
  });

  it("takes a bare name, with no `/` or known extension, only when it is in the repository", () => {
    const text = "- `lib`, `Makefile`, `.nvmrc` and `disabledPaths`; `.`, `..` and `*`";
    expect(scopePaths(text)).toEqual([]);
    const inRepo = new Set(["lib", "Makefile", ".nvmrc", ".", "..", "*"]);
    expect(scopePaths(text, (p) => inRepo.has(p))).toEqual(["lib", "Makefile", ".nvmrc"]);
    expect(scopePaths("`./Makefile`, `./bin`")).toEqual(["Makefile", "bin"]);
  });

  it("holds a file, the files under a directory, and a glob's matches", () => {
    const scope = [
      "README.md",
      "accounts/src",
      "e2e/tests/x/",
      "scripts/lib/*.mjs",
      "apps/**/API.md",
    ];
    for (const f of [
      "README.md",
      "accounts/src/app.ts",
      "e2e/tests/x/a.spec.ts",
      "scripts/lib/factory.mjs",
      "apps/socrates/API.md",
    ])
      expect(inScope(f, scope), f).toBe(true);
    for (const f of [
      "accounts/README.md",
      "accounts/srcs/app.ts",
      "scripts/lib/sub/x.mjs",
      "scripts/factory.mjs",
      "apps/socrates/README.md",
    ])
      expect(inScope(f, scope), f).toBe(false);
  });

  it("finds two Scopes overlapping when a file of one lies in a directory of the other", () => {
    expect(scopesOverlap(["lib/a.mjs"], ["lib/"])).toBe(true);
    expect(scopesOverlap(["lib/"], ["lib/a.mjs"])).toBe(true);
    expect(scopesOverlap(["lib"], ["lib/sub/a.mjs"])).toBe(true);
    expect(scopesOverlap(["lib/a.mjs"], ["test/x.mjs", "lib/a.mjs"])).toBe(true);
  });

  it("compares a glob by its literal prefix, erring towards overlap", () => {
    expect(scopesOverlap(["lib/ui-*.mjs"], ["lib/ui-server.mjs"])).toBe(true);
    expect(scopesOverlap(["lib/ui-*.mjs"], ["lib/ui-other.css"])).toBe(true);
    expect(scopesOverlap(["lib/ui-server.mjs"], ["lib/**/*.mjs"])).toBe(true);
    expect(scopesOverlap(["lib/ui-*.mjs"], ["lib/"])).toBe(true);
    expect(scopesOverlap(["lib/**"], ["lib/ui-*.mjs"])).toBe(true);
    expect(scopesOverlap(["**/*.md"], ["test/x.mjs"])).toBe(true);
    expect(scopesOverlap(["lib/ui-*.mjs"], ["lib/bundle.mjs"])).toBe(false);
    expect(scopesOverlap(["lib/ui-*.mjs"], ["test/ui-*.mjs"])).toBe(false);
  });

  it("counts a shared CHANGELOG.md as an overlap, with no exemption", () => {
    expect(scopesOverlap(["lib/a.mjs", "CHANGELOG.md"], ["test/b.mjs", "CHANGELOG.md"])).toBe(true);
  });

  it("finds no overlap between Scopes that share no path", () => {
    expect(scopesOverlap(["lib/a.mjs"], ["lib/b.mjs"])).toBe(false);
    expect(scopesOverlap(["lib/a.mjs"], ["lib/a.mjs.bak"])).toBe(false);
    expect(scopesOverlap(["lib/"], ["libx/a.mjs"])).toBe(false);
    expect(scopesOverlap(["README.md"], ["docs/README.md"])).toBe(false);
    expect(scopesOverlap([], ["lib/"])).toBe(false);
  });

  it("finds the globs that match a file in every directory", () => {
    expect(broadScopePaths(["**/", "*.ts", "**/*.md", "apps/**/API.md", "scripts/"])).toEqual([
      "**/",
      "*.ts",
      "**/*.md",
    ]);
    expect(scopePaths("- `**/`\n- `./**/*.ts`")).toEqual(["**/", "**/*.ts"]);
  });

  it("escalates a file moved out of an escalating path, counted at both ends", () => {
    // branchFacts() lists a rename as its old path and its new one (git diff --no-renames).
    expect(
      escalatingChanges(["accounts/migrations/0003_x.sql", "accounts/src/x.sql"], {
        scope: ["accounts/"],
        config: station,
      }),
    ).toEqual([{ kind: "migration", files: ["accounts/migrations/0003_x.sql"] }]);
  });

  it("escalates the changed files outside the Scope, only when given one", () => {
    const files = ["accounts/src/app.ts", "gateway/src/index.ts"];
    expect(escalatingChanges(files, { scope: ["accounts/"] })).toEqual([
      { kind: "files outside the packet's Scope", files: ["gateway/src/index.ts"] },
    ]);
    expect(escalatingChanges(files)).toEqual([]);
  });
});

describe("packet commands", () => {
  it("runs the tests, lint, typecheck and checks a packet names, each once", () => {
    const text = [
      "Run `pnpm vitest run --config vitest.config.ts scripts/factory.test.mjs`.",
      "- `pnpm --filter accounts exec vitest run test/passkeys.test.ts` passes",
      "- `pnpm --filter research-together run test`, `pnpm --filter socrates test`",
      "- `pnpm run test -- scripts/factory.test.mjs` and `pnpm exec tsc --noEmit`",
      "- `pnpm --filter accounts exec vitest run test/passkeys.test.ts` again",
    ].join("\n");
    expect(packetCommands(text, undefined, undefined, withVitest)).toEqual({
      run: [
        ["vitest", "run", "--config", "vitest.config.ts", "scripts/factory.test.mjs"],
        ["--filter", "accounts", "exec", "vitest", "run", "test/passkeys.test.ts"],
        ["--filter", "research-together", "run", "test"],
        ["--filter", "socrates", "test"],
        ["run", "test", "--", "scripts/factory.test.mjs"],
        ["exec", "tsc", "--noEmit"],
      ],
      skipped: [],
    });
  });

  it("leaves browser tests, operator steps, the station's checks and shell syntax", () => {
    const text = [
      "`pnpm e2e --project research-together`,",
      "`pnpm register-client socrates`, `pnpm run lint`, `pnpm test`, `pnpm run check-config`,",
      "`pnpm factory <n> --force --dry-run`, `pnpm run test | tail`, `pnpm deploy`,",
      '`pnpm --filter accounts exec vitest run -t "dead link"`, `gh run view 1`, `accounts/src/app.ts`',
    ].join("\n");
    const { run, skipped } = packetCommands(text, station);
    expect(run).toEqual([]);
    expect(skipped.map((s) => s.command)).toEqual([
      "pnpm e2e --project research-together",
      "pnpm register-client socrates",
      "pnpm run lint",
      "pnpm test",
      "pnpm run check-config",
      "pnpm factory <n> --force --dry-run",
      "pnpm run test | tail",
      "pnpm deploy",
      'pnpm --filter accounts exec vitest run -t "dead link"',
    ]);
    expect(skipped[0].why).toContain("CI's e2e job");
    expect(skipped[1].why).toBe("an operator step, for after the PR");
    expect(skipped[2].why).toBe("one of the station's own checks");
    expect(skipped[4].why).toBe(
      "one of the station's own checks (check-config --allow-operator-steps)",
    );
    expect(skipped[7].why).toBe("not a test, lint, typecheck or check the station runs");
  });

  it("runs vitest or jest only when the root package.json depends on it, and tsc always", () => {
    const text =
      "`pnpm exec jest a.test.ts`, `pnpm jest`, `pnpm exec vitest run x`, `pnpm exec tsc -p x`";
    const notRun = "not a test, lint, typecheck or check the station runs";
    const withJest = runnableTools(JSON.stringify({ devDependencies: { jest: "^30" } }));
    expect(packetCommands(text, station, pnpm, withJest)).toEqual({
      run: [["exec", "jest", "a.test.ts"], ["jest"], ["exec", "tsc", "-p", "x"]],
      skipped: [{ command: "pnpm exec vitest run x", why: notRun }],
    });
    expect(packetCommands(text, station, pnpm, runnableTools(JSON.stringify({})))).toEqual({
      run: [["exec", "tsc", "-p", "x"]],
      skipped: [
        { command: "pnpm exec jest a.test.ts", why: notRun },
        { command: "pnpm jest", why: notRun },
        { command: "pnpm exec vitest run x", why: notRun },
      ],
    });
    expect(packetCommands(text, station, pnpm, runnableTools(null)).run).toEqual([
      ["exec", "tsc", "-p", "x"],
    ]);
  });

  it("leaves a command with an ellipsis, a placeholder for its arguments", () => {
    const text = "`pnpm exec vitest run …`, `pnpm exec vitest run ...`, `pnpm exec tsc -p a..b`";
    expect(packetCommands(text, station, pnpm, withVitest)).toEqual({
      run: [["exec", "tsc", "-p", "a..b"]],
      skipped: [
        {
          command: "pnpm exec vitest run …",
          why: "not plain words: it has shell syntax, quotes or a placeholder",
        },
        {
          command: "pnpm exec vitest run ...",
          why: "not plain words: it has shell syntax, quotes or a placeholder",
        },
      ],
    });
  });

  it("runs vitest in a repository whose root package.json depends on it", () => {
    const tools = runnableTools(readFileSync(path.join(repoRoot, "package.json"), "utf8"));
    expect(tools).toContain("vitest");
    expect(packetCommands("`pnpm exec vitest run x`", station, pnpm, tools).run).toEqual([
      ["exec", "vitest", "run", "x"],
    ]);
  });
});

describe("built from pnpm's entry", () => {
  it("lists the session's tools", () => {
    expect(sessionAllowedTools()).toEqual(sessionAllowedTools(pnpm));
    expect(sessionAllowedTools(pnpm)).toEqual([
      "Edit(./**)",
      "Write(./**)",
      "TodoWrite",
      "Bash(pnpm run:*)",
      "Bash(pnpm exec vitest:*)",
      "Bash(pnpm exec tsc:*)",
      "Bash(pnpm --filter * run:*)",
      "Bash(pnpm --filter * test:*)",
      "Bash(pnpm --filter * typecheck:*)",
      "Bash(pnpm --filter * lint:*)",
      "Bash(pnpm --filter * exec vitest:*)",
      "Bash(pnpm --filter * exec tsc:*)",
      "Bash(pnpm --filter * add:*)",
      "Bash(pnpm --filter * remove:*)",
      "Bash(pnpm add:*)",
      "Bash(pnpm install:*)",
      "Bash(pnpm remove:*)",
      "Bash(pnpm check-config:*)",
      "Bash(node:*)",
      "Bash(python3:*)",
      "Bash(python:*)",
      "Bash(git status:*)",
      "Bash(git diff:*)",
      "Bash(git log:*)",
      "Bash(git show:*)",
      "Bash(git add:*)",
      "Bash(git commit:*)",
      "Bash(git rm:*)",
      "Bash(git mv:*)",
      "Bash(ls:*)",
    ]);
    expect(sessionDeniedTools()).toEqual(sessionDeniedTools(pnpm));
  });

  it("escalates on pnpm's lockfile, workspace and config files, and its package.json field", () => {
    const files = ["pnpm-lock.yaml", "pnpm-workspace.yaml", ".npmrc", "README.md"];
    expect(escalatingChanges(files, { packageManager: pnpm })).toEqual([
      { kind: "lint, type or test configuration", files: ["pnpm-workspace.yaml", ".npmrc"] },
      { kind: "dependencies", files: ["pnpm-lock.yaml"] },
    ]);
    expect(escalatingChanges(files, { packageManager: pnpm })).toEqual(escalatingChanges(files));
    const before = JSON.stringify({ pnpm: { onlyBuiltDependencies: [] } });
    const after = JSON.stringify({ pnpm: { onlyBuiltDependencies: ["esbuild"] } });
    expect(dependenciesChanged(before, after, pnpm)).toBe(true);
    expect(dependenciesChanged(before, before, pnpm)).toBe(false);
  });

  it("reads a packet's pnpm commands", () => {
    const text =
      "`pnpm -F accounts test`, `pnpm --filter`, `pnpm run lint`, `npm test`, `pnpm exec vitest run`";
    expect(packetCommands(text, station, pnpm)).toEqual(packetCommands(text, station));
    expect(packetCommands(text, station, pnpm, withVitest)).toEqual({
      run: [
        ["-F", "accounts", "test"],
        ["exec", "vitest", "run"],
      ],
      skipped: [
        { command: "pnpm --filter", why: "a --filter with no package" },
        { command: "pnpm run lint", why: "one of the station's own checks" },
      ],
    });
  });
});

describe("terminal state", () => {
  const pass = { name: "test", command: "pnpm run test", ok: true, tail: "" };
  const fail = { ...pass, ok: false, tail: "1 failed" };
  const ready = { state: "PR_READY", summary: "Fixed.", uncertainty: "None." };
  const base = { claim: ready, commits: 1, checks: [pass], escalating: [], dirty: [] };

  it("is PR_READY only with commits, passing checks and nothing escalating", () => {
    expect(decide(base).state).toBe("PR_READY");
  });

  it("takes the session's word when it stops short", () => {
    for (const state of ["NO_OP", "ESCALATE", "RETRYABLE_FAILURE"])
      expect(decide({ ...base, claim: { ...ready, state } }).state).toBe(state);
  });

  it("gives the session's reason for stopping short", () => {
    const claim = {
      ...ready,
      state: "RETRYABLE_FAILURE",
      reason: "api.anthropic.com was refused.",
    };
    expect(decide({ ...base, claim })).toEqual({
      state: "RETRYABLE_FAILURE",
      reasons: ["api.anthropic.com was refused."],
    });
    expect(decide({ ...base, claim: { ...ready, state: "NO_OP" } }).reasons).toEqual([
      "the session stopped with NO_OP and gave no reason",
    ]);
  });

  it("does not take PR_READY on the session's word", () => {
    expect(decide({ ...base, commits: 0 })).toEqual({
      state: "RETRYABLE_FAILURE",
      reasons: ["the session claimed PR_READY but committed nothing"],
    });
    expect(decide({ ...base, checks: [pass, fail] }).reasons).toEqual(["`pnpm run test` failed"]);
    expect(decide({ ...base, dirty: ["a.ts"] }).state).toBe("RETRYABLE_FAILURE");
    expect(decide({ ...base, claim: null }).state).toBe("RETRYABLE_FAILURE");
    expect(decide({ ...base, claim: { ...ready, state: "DONE" } }).state).toBe("RETRYABLE_FAILURE");
  });

  it("escalates a passing change that touches deploy config", () => {
    const escalating = [{ kind: "deploy config", files: ["accounts/wrangler.jsonc"] }];
    expect(decide({ ...base, escalating })).toEqual({
      state: "ESCALATE",
      reasons: ["changes deploy config: accounts/wrangler.jsonc"],
    });
  });

  it("escalates a failing change that touches a migration, with the failure among its reasons", () => {
    const escalating = [{ kind: "migration", files: ["accounts/migrations/0009_x.sql"] }];
    expect(decide({ ...base, checks: [pass, fail], escalating })).toEqual({
      state: "ESCALATE",
      reasons: ["changes migration: accounts/migrations/0009_x.sql", "`pnpm run test` failed"],
    });
  });

  it("escalates an escalating change whatever the session claims", () => {
    const escalating = [{ kind: "CI or agent settings", files: [".github/workflows/ci.yml"] }];
    for (const state of ["NO_OP", "RETRYABLE_FAILURE"])
      expect(
        decide({ ...base, claim: { ...ready, state, reason: "Gave up." }, escalating }),
      ).toEqual({
        state: "ESCALATE",
        reasons: ["changes CI or agent settings: .github/workflows/ci.yml", "Gave up."],
      });
    expect(decide({ ...base, claim: null, escalating })).toEqual({
      state: "ESCALATE",
      reasons: [
        "changes CI or agent settings: .github/workflows/ci.yml",
        "the session ended without a valid final answer",
      ],
    });
  });
});

describe("claim", () => {
  it("comes from the structured output, or the last JSON block in the text", () => {
    const claim = { state: "NO_OP", summary: "Passes on main.", uncertainty: "None." };
    expect(claimFrom({ structured_output: claim })).toEqual(claim);
    expect(claimFrom({ result: `Done.\n\n\`\`\`json\n${JSON.stringify(claim)}\n\`\`\`` })).toEqual(
      claim,
    );
    expect(claimFrom({ result: "No answer." })).toBeNull();
    expect(claimFrom(null)).toBeNull();
  });
});

describe("evidence", () => {
  const run = {
    issue: { number: 7, title: "x" },
    state: "ESCALATE",
    reasons: ["changes deploy config: accounts/wrangler.jsonc"],
    claim: {
      state: "PR_READY",
      summary: "Mapped the code to a sentence.",
      reproduction: { command: "pnpm e2e passkeys", before: "1 failed", after: "1 passed" },
      validation: ["pnpm run test: passed"],
      uncertainty: "The browser test was not run.",
    },
    checks: [
      { name: "lint", command: "pnpm run lint", ok: true, tail: "" },
      { name: "test", command: "pnpm run test", ok: false, tail: "boom ``` fence" },
    ],
    escalating: [{ kind: "deploy config", files: ["accounts/wrangler.jsonc"] }],
    files: ["accounts/wrangler.jsonc"],
    commits: ["abc1234 Map the error code"],
    base: "origin/main",
    cost: 1.234,
  };

  it("says the session was resumed once after an early claim, and only then", () => {
    const sentence = "the station resumed it once after the agents finished";
    const body = evidence({ ...run, forPr: false, followedUp: true });
    expect(body).toContain(sentence);
    expect(body.indexOf(sentence)).toBeLessThan(body.indexOf("session cost"));
    expect(evidence({ ...run, forPr: false })).not.toContain(sentence);
    expect(evidence({ ...run, forPr: false, followedUp: false })).not.toContain(sentence);
  });

  it("opens a PR description with Closes and carries the evidence", () => {
    const body = evidence({ ...run, forPr: true });
    expect(body.startsWith("Closes #7.\n")).toBe(true);
    expect(body).toContain("**Factory run: `ESCALATE`**");
    expect(body).toContain("- deploy config: `accounts/wrangler.jsonc`");
    expect(body).toContain("Before the change:");
    expect(body).toContain("- ❌ `pnpm run test`");
    expect(body).toContain("````\nboom ``` fence\n````");
    expect(body).toContain("The browser test was not run.");
    expect(body).toContain("session cost $1.23");
  });

  it("ends with the pending operator steps as a checklist, and has none when there are none", () => {
    const body = evidence({
      ...run,
      forPr: true,
      operatorSteps: ["pnpm register-client socrates"],
      config: station,
    });
    expect(body.trimEnd().endsWith("- [ ] `pnpm register-client socrates`")).toBe(true);
    expect(body).toContain("### Operator steps, before the merge");
    expect(body).toContain("`node scripts/check-config.mjs --json` lists these as pending.");
    expect(evidence({ ...run, forPr: true, operatorSteps: [] })).not.toContain("Operator steps");
    expect(evidence({ ...run, forPr: true })).not.toContain("Operator steps");
  });

  it("reads the operator steps from check-config --json", () => {
    expect(
      operatorStepsFrom(
        JSON.stringify({ problems: [], operatorSteps: ["pnpm register-client socrates"] }),
      ),
    ).toEqual(["pnpm register-client socrates"]);
    expect(operatorStepsFrom("> widgets@ check-config\nnot json")).toEqual([]);
    expect(operatorStepsFrom("{}")).toEqual([]);
  });

  it("lists the packet commands the station did not run, and why", () => {
    const skipped = [{ command: "pnpm e2e passkeys", why: "a browser test: CI's e2e job runs it" }];
    const body = evidence({ ...run, forPr: true, skipped });
    expect(body).toContain("### Packet commands the station did not run");
    expect(body).toContain("- `pnpm e2e passkeys`: a browser test: CI's e2e job runs it");
    expect(evidence({ ...run, forPr: true })).not.toContain("did not run");
  });

  it("is the same with a bundle ID on the run, and never carries it", () => {
    const id = "1a2b3c4d-0000-4000-8000-000000000000";
    for (const forPr of [true, false]) {
      const body = evidence({ ...run, bundle: id, forPr });
      expect(body).toBe(evidence({ ...run, forPr }));
      expect(body).not.toContain("1a2b3c4d");
    }
  });

  it("leaves Closes out of an issue comment", () => {
    expect(evidence({ ...run, forPr: false }).startsWith("**Factory run")).toBe(true);
  });

  it("lists the screenshots after the checks, and has no such section without them", () => {
    const config = parseConfig(
      JSON.stringify({ screenshots: { paths: ["ui/src/"], args: ["run", "screenshots"] } }),
    );
    const body = evidence({ ...run, forPr: true, config, screenshots: ["board.png", "card.jpg"] });
    const section = [
      "### Screenshots",
      "",
      "The station took these with `pnpm run screenshots` after the change. They are attached to the PR.",
      "",
      "- `board.png`",
      "- `card.jpg`",
      "",
    ].join("\n");
    expect(body).toContain(section);
    expect(body.indexOf("### Screenshots")).toBeGreaterThan(body.indexOf("</details>"));
    expect(body.indexOf("### Screenshots")).toBeLessThan(body.indexOf("### Other checks"));
    expect(evidence({ ...run, forPr: true, config })).not.toContain("Screenshots");
    expect(evidence({ ...run, forPr: true, config, screenshots: [] })).toBe(
      evidence({ ...run, forPr: true }),
    );
  });
});

describe("publish command", () => {
  it("single-quotes a plain value", () => {
    expect(shellQuote("feat/219-x")).toBe("'feat/219-x'");
  });

  it("keeps a value with a space as one argument", () => {
    expect(shellQuote("/r w/x")).toBe("'/r w/x'");
  });

  it("writes an embedded single quote as '\\''", () => {
    expect(shellQuote("Bob's")).toBe("'Bob'\\''s'");
  });

  it("takes the PR title from the only commit's subject", () => {
    expect(prTitle({ commits: ["abc1234 Print the line"], issueTitle: "Issue" })).toBe(
      "Print the line",
    );
  });

  it("takes the PR title from the issue when there are several commits", () => {
    expect(
      prTitle({ commits: ["abc1234 Print the line", "def5678 Fix it"], issueTitle: "Issue" }),
    ).toBe("Issue");
  });

  it("prints the push and gh pr create as one quoted line with a title", () => {
    const line = publishCommand({
      worktree: "/r w/.claude/worktrees/factory-219",
      branch: "feat/219-x",
      repo: "acme/widgets",
      title: "Print Bob's line",
      bodyFile: "/r w/.factory/runs/219-t/evidence.md",
    });
    expect(line).toBe(
      "git -C '/r w/.claude/worktrees/factory-219' push -u origin 'feat/219-x' && gh pr create -R 'acme/widgets' --draft --head 'feat/219-x' --title 'Print Bob'\\''s line' --body-file '/r w/.factory/runs/219-t/evidence.md'",
    );
    expect(line).not.toContain("\n");
    expect(line.split(" && ")).toHaveLength(2);
  });

  it("force-pushes with force and nothing to supersede or delete", () => {
    const line = publishCommand({
      worktree: "/r/.claude/worktrees/factory-219",
      branch: "feat/219-x",
      repo: "acme/widgets",
      title: "T",
      bodyFile: "/r/e.md",
      force: true,
    });
    expect(line).toBe(
      "git -C '/r/.claude/worktrees/factory-219' push --force-with-lease -u origin 'feat/219-x' && gh pr create -R 'acme/widgets' --draft --head 'feat/219-x' --title 'T' --body-file '/r/e.md'",
    );
  });

  it("closes earlier PRs, force-pushes, opens the PR, then deletes earlier remote branches", () => {
    const line = publishCommand({
      worktree: "/r/.claude/worktrees/factory-219",
      branch: "feat/219-new",
      repo: "acme/widgets",
      title: "T",
      bodyFile: "/r/e.md",
      force: true,
      supersedes: [12, 34],
      deleteBranches: ["feat/219-old"],
    });
    expect(line.split(" && ")).toEqual([
      "gh pr close '12' -R 'acme/widgets' --comment 'Superseded by a new factory run.'",
      "gh pr close '34' -R 'acme/widgets' --comment 'Superseded by a new factory run.'",
      "git -C '/r/.claude/worktrees/factory-219' push --force-with-lease -u origin 'feat/219-new'",
      "gh pr create -R 'acme/widgets' --draft --head 'feat/219-new' --title 'T' --body-file '/r/e.md'",
      "git -C '/r/.claude/worktrees/factory-219' push origin --delete 'feat/219-old'",
    ]);
  });

  it("opens the PR ready for review, with no --draft, with draft false", () => {
    const line = publishCommand({
      worktree: "/r/w",
      branch: "feat/219-x",
      repo: "acme/widgets",
      title: "T",
      bodyFile: "/r/e.md",
      draft: false,
    });
    expect(line).toBe(
      "git -C '/r/w' push -u origin 'feat/219-x' && gh pr create -R 'acme/widgets' --head 'feat/219-x' --title 'T' --body-file '/r/e.md'",
    );
  });

  it("changes only the create part with draft false, force, supersedes and deleteBranches", () => {
    const line = publishCommand({
      worktree: "/r/.claude/worktrees/factory-219",
      branch: "feat/219-new",
      repo: "acme/widgets",
      title: "T",
      bodyFile: "/r/e.md",
      draft: false,
      force: true,
      supersedes: [12, 34],
      deleteBranches: ["feat/219-old"],
    });
    expect(line.split(" && ")).toEqual([
      "gh pr close '12' -R 'acme/widgets' --comment 'Superseded by a new factory run.'",
      "gh pr close '34' -R 'acme/widgets' --comment 'Superseded by a new factory run.'",
      "git -C '/r/.claude/worktrees/factory-219' push --force-with-lease -u origin 'feat/219-new'",
      "gh pr create -R 'acme/widgets' --head 'feat/219-new' --title 'T' --body-file '/r/e.md'",
      "git -C '/r/.claude/worktrees/factory-219' push origin --delete 'feat/219-old'",
    ]);
  });
});

describe("prCreateArgs", () => {
  const run = { repo: "acme/widgets", branch: "feat/219-x", title: "T", bodyFile: "/r/e.md" };

  it("passes --draft with draft true", () => {
    expect(prCreateArgs({ ...run, draft: true })).toEqual([
      "pr",
      "create",
      "-R",
      "acme/widgets",
      "--draft",
      "--base",
      "main",
      "--head",
      "feat/219-x",
      "--title",
      "T",
      "--body-file",
      "/r/e.md",
    ]);
  });

  it("leaves out --draft with draft false", () => {
    expect(prCreateArgs({ ...run, draft: false })).toEqual([
      "pr",
      "create",
      "-R",
      "acme/widgets",
      "--base",
      "main",
      "--head",
      "feat/219-x",
      "--title",
      "T",
      "--body-file",
      "/r/e.md",
    ]);
  });

  it("attaches each file after --body-file", () => {
    const args = prCreateArgs({ ...run, draft: false, attach: ["/r/a.png", "/r/b.png"] });
    expect(args.slice(-6)).toEqual([
      "--body-file",
      "/r/e.md",
      "--attach",
      "/r/a.png",
      "--attach",
      "/r/b.png",
    ]);
    expect(prCreateArgs({ ...run, draft: false, attach: [] })).toEqual(
      prCreateArgs({ ...run, draft: false }),
    );
  });
});

describe("issue images", () => {
  const asset = (id) => `https://github.com/user-attachments/assets/${id}`;

  it("finds a markdown image with its alt text", () => {
    expect(issueImages(`![shot](${asset("abc")})`)).toEqual([
      { url: asset("abc"), alt: "shot", source: "body" },
    ]);
  });

  it("finds an HTML image whatever the order of its attributes", () => {
    expect(issueImages(`<img width="300" alt="x" src="${asset("def")}">`)).toEqual([
      { url: asset("def"), alt: "x", source: "body" },
    ]);
    expect(issueImages(`<img src='${asset("def")}' />`)).toEqual([
      { url: asset("def"), alt: "", source: "body" },
    ]);
  });

  it("lists the body's images before each comment's, with the comment's author and time", () => {
    const comments = [
      {
        author: { login: "bob" },
        createdAt: "2026-11-25T10:00:00Z",
        body: `![](${asset("ghi")})`,
      },
    ];
    expect(issueImages(`text ![a](${asset("one")}) text`, comments)).toEqual([
      { url: asset("one"), alt: "a", source: "body" },
      { url: asset("ghi"), alt: "", source: "comment by bob at 2026-11-25T10:00:00Z" },
    ]);
  });

  it("keeps GitHub's hosts only, over https", () => {
    const body = [
      "![](https://example.com/a.png)",
      "![](http://github.com/user-attachments/assets/plain)",
      "![](https://github.com/acme/widgets/blob/main/x.png)",
      "![](https://user-images.githubusercontent.com/1/a.png)",
      "![](https://private-user-images.githubusercontent.com/1/b.png?jwt=x)",
      "![](https://raw.githubusercontent.com/acme/widgets/main/c.png)",
      "![](https://githubusercontent.com.example.com/d.png)",
    ].join("\n");
    expect(issueImages(body).map((i) => i.url)).toEqual([
      "https://user-images.githubusercontent.com/1/a.png",
      "https://private-user-images.githubusercontent.com/1/b.png?jwt=x",
      "https://raw.githubusercontent.com/acme/widgets/main/c.png",
    ]);
  });

  it("leaves out an image inside a code fence", () => {
    const body = `\`\`\`md\n![](${asset("fenced")})\n\`\`\`\n\n~~~\n<img src="${asset("tilde")}">\n~~~\n![](${asset("after")})`;
    expect(issueImages(body).map((i) => i.url)).toEqual([asset("after")]);
  });

  it("lists a repeated URL once, at its first place", () => {
    const comments = [{ author: { login: "a" }, createdAt: "t", body: `![](${asset("x")})` }];
    expect(issueImages(`![first](${asset("x")}) ![again](${asset("x")})`, comments)).toEqual([
      { url: asset("x"), alt: "first", source: "body" },
    ]);
  });

  it("lists at most 10 images, the first 10", () => {
    const body = Array.from({ length: 12 }, (_, i) => `![](${asset(i)})`).join("\n");
    const found = issueImages(body);
    expect(found).toHaveLength(10);
    expect(found.at(-1)?.url).toBe(asset(9));
  });

  it("gives an empty list and no note for a body and comments with no images", () => {
    const comments = [{ author: { login: "a" }, createdAt: "t", body: "no pictures" }];
    expect(issueImages("just text, [a link](https://github.com)", comments)).toEqual([]);
    expect(issueImages("", [])).toEqual([]);
    expect(imagesNote([])).toBe("");
  });

  it("lists each saved file, where it came from, and each image that could not be fetched", () => {
    const note = imagesNote([
      { url: asset("a"), alt: "the card", source: "body", file: "/run/images/image-1.png" },
      {
        url: asset("b"),
        alt: "",
        source: "comment by bob at 2026-11-25T10:00:00Z",
        file: "/run/images/image-2.jpg",
      },
      { url: asset("c"), alt: "", source: "body", skipped: "HTTP 404" },
    ]);
    expect(note).toBe(
      [
        "The issue holds 3 images. 2 of them are saved as files you can open with the Read tool:",
        "- /run/images/image-1.png (from the body; alt: the card)",
        "- /run/images/image-2.jpg (from a comment by bob at 2026-11-25T10:00:00Z)",
        "These could not be fetched:",
        `- ${asset("c")} (from the body): HTTP 404`,
      ].join("\n"),
    );
    expect(imagesNote([{ url: asset("a"), alt: "", source: "body", file: "/i/image-1.gif" }])).toBe(
      "The issue holds 1 image. It is saved as a file you can open with the Read tool:\n- /i/image-1.gif (from the body)",
    );
    expect(
      imagesNote([{ url: asset("a"), alt: "", source: "body", skipped: "not an image" }]),
    ).toBe(
      `The issue holds 1 image.\nThese could not be fetched:\n- ${asset("a")} (from the body): not an image`,
    );
  });

  it("lists a local idea's images in the idea's wording", () => {
    expect(localImagesNote([])).toBe("");
    expect(localImagesNote(["/p/k.images/image-1.png", "/p/k.images/image-2.jpg"])).toBe(
      [
        "The idea holds 2 images. They are saved as files you can open with the Read tool:",
        "- /p/k.images/image-1.png",
        "- /p/k.images/image-2.jpg",
      ].join("\n"),
    );
    expect(localImagesNote(["/p/k.images/image-1.gif"])).toBe(
      "The idea holds 1 image. It is saved as a file you can open with the Read tool:\n- /p/k.images/image-1.gif",
    );
  });

  it("names the file from the response's content type", () => {
    expect(imageFileName(1, "image/png")).toBe("image-1.png");
    expect(imageFileName(2, "image/jpeg; charset=binary")).toBe("image-2.jpg");
    expect(imageFileName(3, "IMAGE/GIF")).toBe("image-3.gif");
    expect(imageFileName(4, "image/webp")).toBe("image-4.webp");
    expect(imageFileName(5, "text/html")).toBeNull();
    expect(imageFileName(6, "")).toBeNull();
  });
});

describe("factory's arguments", () => {
  const script = path.join(repoRoot, "bin", "zymase.mjs");
  const watched = [
    path.join(repoRoot, ".factory", "packets"),
    path.join(repoRoot, ".factory", "runs"),
    path.join(repoRoot, ".claude", "worktrees"),
  ];
  const listing = (dir) => (existsSync(dir) ? readdirSync(dir).sort() : []);
  /**
   * Runs the CLI with an empty PATH, so a version that goes on to call gh or
   * claude fails fast, and checks it left no new file under the watched directories.
   */
  const cli = (...args) => {
    const before = watched.map(listing);
    const r = spawnSync(process.execPath, [script, "build", ...args], {
      encoding: "utf8",
      env: { PATH: "" },
      timeout: 10_000,
    });
    expect(watched.map(listing)).toEqual(before);
    return r;
  };

  it.each([[["--help"]], [["-h"]], [["123", "--help"]], [["123", "--post", "-h"]]])(
    "prints the station's help for %j",
    (args) => {
      const r = cli(...args);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("Usage: zymase build");
      expect(r.stdout).toMatch(/terminal state/);
      for (const o of ["--post", "--force", "--budget", "--repairs"]) expect(r.stdout).toContain(o);
      expect(r.stdout).not.toContain("--stack-on");
      expect(r.stdout).not.toContain("--dry-run");
      expect(r.stdout).toContain("zymase --help");
    },
  );

  it.each([
    [[]],
    [["123", "--dryrun"]],
    [["123", "--dry-run"]],
    [["--repairs", "2"]],
    [["123", "--budget", "abc"]],
    [["123", "--force", "--budget", "abc"]],
    [["123", "--repairs", "x"]],
    [["123", "--stack-on", "x"]],
    [["123", "--stack-on", "123"]],
    [["123", "--stack-on"]],
    [["123", "456"]],
    [["draft", "123"]],
  ])("rejects %j with exit 2 and a message on stderr", (args) => {
    const r = cli(...args);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("--help");
    expect(r.stdout).toBe("");
  });

  it("accepts --force and reports the bad --budget, not an unknown option", () => {
    const r = cli("123", "--force", "--budget", "abc");
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("Not a number of USD");
    expect(r.stderr).not.toContain("unknown option");
  });

  it("exits 1, naming yarn, in a repository with only yarn.lock", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "factory-yarn-"));
    try {
      mkdirSync(path.join(dir, ".git"));
      writeFileSync(path.join(dir, "yarn.lock"), "");
      // An empty PATH, so a version that goes on to call git, gh or claude fails fast.
      const r = spawnSync(process.execPath, [script, "build", "123"], {
        cwd: dir,
        encoding: "utf8",
        env: { PATH: "" },
        timeout: 10_000,
      });
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("yarn (yarn.lock)");
      expect(r.stdout).toBe("");
      expect(readdirSync(dir).sort()).toEqual([".git", "yarn.lock"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
