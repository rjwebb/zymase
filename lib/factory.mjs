// @ts-check
/**
 * The parts of the factory station (`zymase build`, lib/build.mjs) that
 * decide things: reading a task packet out of an issue, sorting a branch's
 * changed files, choosing the terminal state and writing the evidence. No
 * network calls here, and no file reads or git calls but `loadConfig`'s,
 * `checkoutRoot`'s and `earlierRunLeftovers`'s, so all of it is unit-tested
 * (test/factory.test.mjs).
 *
 * How a run goes, step by step, is the module comment of lib/build.mjs; the
 * functions here that each step uses:
 *   1. `readPacket`, `blockers`, `scopePaths`, `broadScopePaths`;
 *   2. `branchName`, `worktreeName`, `shortBundleId`, `earlierRunLeftovers`;
 *   3. `sessionAllowedTools`, `sessionDeniedTools`, `readRules`,
 *      `readDenials`, `sessionSettings`, `QUIET_SESSION_SETTINGS`,
 *      `issueImages`, `imagesNote`,
 *      `CLAIM_SCHEMA`; for a Codex session `sandboxReadDenials` and
 *      `CODEX_CLAIM_SCHEMA`;
 *   4. `packetCommands`, `runnableTools`, `checkSandboxSettings`,
 *      `checkWriteRules`, `screenshotsWanted`, `CHECK_TIMEOUT_MS`;
 *   5. `decide`, `escalatingChanges`, `escalationRules`, `inScope`,
 *      `weakenedTests`, `suppressedLint`, `dependenciesChanged`,
 *      `scriptsChanged`, `configFieldsChanged`;
 *   6. `evidence`, `operatorStepsFrom`, `prTitle`, `publishCommand`.
 *
 * `scopesOverlap` is not a station step: `zymase ui`'s build queue
 * (lib/ui-queue.mjs) uses it to hold builds whose Scopes would conflict.
 * Nor are `machineryScopePaths`, `escalatingScopePaths` and
 * `escalatingSummary`: `zymase check` and the drafting prompt use them to
 * warn about a Scope the station's escalation rules match.
 *
 * What is particular to one repository (its own escalating paths, local
 * secrets, extra checks, commands a packet may name that the station never
 * runs, operator steps and session rules) comes from its station config,
 * `.factory/config.json` (`loadConfig`; its fields are described on
 * `DEFAULT_CONFIG`), passed in to the functions that use it. Without the
 * file, the generic defaults here apply alone.
 */
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { PACKAGE_MANAGERS } from "./package-manager.mjs";

/** @typedef {import("./package-manager.mjs").PackageManager} PackageManager */
/**
 * @typedef {{ kind: string, examples: string[], test: (f: string) => boolean }} EscalationRule
 *   a reason a changed file escalates a run: its `kind`, `examples` of its files
 *   for the drafting prompt, and `test`, whether a path relative to the
 *   repository root is one of them
 */

/** The package manager a function uses when none is given: pnpm's entry. */
const PNPM = PACKAGE_MANAGERS.pnpm;

/** The station config's path, relative to the repository root. */
export const CONFIG_PATH = ".factory/config.json";

/**
 * @typedef {{
 *   escalate: { kind: string, paths: string[] }[],
 *   denyRead: string[],
 *   checks: { name: string, args: string[], readOnly: boolean }[],
 *   skipCommands: { command: string, reason: string }[],
 *   operatorSteps: { cmd: string, args: string[] } | null,
 *   screenshots: { paths: string[], args: string[], allowMachLookup: string[] } | null,
 *   rules: string | null,
 *   rulesText: string,
 * }} StationConfig
 */

/**
 * The config with nothing particular to a repository: the generic defaults alone.
 *
 * The station config. What is particular to a repository is in its
 * `.factory/config.json`, read from the checkout the command runs in
 * (`loadConfig`), never from a run's worktree, so a session cannot change the
 * rules it is judged by. `zymase init` writes a starter one with every field
 * at its default (`STARTER_CONFIG` in lib/init.mjs), to fill in. Every field
 * is optional; without the file the generic rules alone apply, and a
 * malformed field stops the run with a message naming it (`parseConfig`).
 * For example:
 *
 *   {
 *     "escalate": [
 *       { "kind": "deploy config", "paths": ["**\/wrangler.toml"] },
 *       { "kind": "migration", "paths": ["**\/migrations/"] },
 *       { "kind": "station or agent settings", "paths": ["scripts/"] }
 *     ],
 *     "denyRead": [".dev.vars", "**\/.dev.vars", ".certs/"],
 *     "checks": [
 *       { "name": "config", "args": ["run", "check-config", "--allow-operator-steps"], "readOnly": true }
 *     ],
 *     "skipCommands": [
 *       { "command": "e2e", "reason": "a browser test: CI's e2e job runs it" },
 *       { "command": "register-client", "reason": "an operator step, for after the PR" }
 *     ],
 *     "operatorSteps": { "cmd": "node", "args": ["scripts/check-config.mjs", "--json"] },
 *     "screenshots": {
 *       "paths": ["ui/src/", "apps/*\/src/**\/*.tsx"],
 *       "args": ["run", "screenshots"],
 *       "allowMachLookup": ["com.apple.example.service"]
 *     },
 *     "rules": ".factory/rules.md"
 *   }
 *
 * - `escalate`: `[{ kind, paths }]`, paths and globs whose change escalates
 *   (`escalationRules`, step 5 in lib/build.mjs), in addition to the generic
 *   ones (`escalating`).
 * - `denyRead`: repository-relative secret paths and globs the session and
 *   the checks may not read (`readDenials` for the session, `checkSandboxSettings`
 *   for the checks, `sandboxReadDenials` for a Codex session).
 * - `checks`: `[{ name, args, readOnly }]`, station checks run after lint,
 *   typecheck and test, `args` being the words after the package manager's
 *   binary (`pnpm <args>`). A `readOnly` one writes nothing but the run's
 *   scratch directory (`checkWriteRules`). `lint`, `typecheck`, `test`,
 *   `operator-steps` and `screenshots` are the station's own names
 *   (`BUILT_IN_CHECKS`) and cannot be used.
 * - `skipCommands`: `[{ command, reason }]`, the first word after `pnpm` of a
 *   packet command the station never runs, and why (`packetCommands`).
 * - `operatorSteps`: `{ cmd, args }`, a command whose JSON output's
 *   `operatorSteps` list becomes the PR's operator checklist
 *   (`operatorStepsFrom`, `evidence`).
 * - `screenshots`: `{ paths, args, allowMachLookup }`, a command that takes
 *   screenshots of a UI change, run as the station's `screenshots` check
 *   when a changed file matches one of `paths` (repository-relative paths or
 *   globs, matched as Scope paths are: `screenshotsWanted`). `args` are the
 *   words after the package manager's binary (`pnpm <args>`). The command
 *   gets an empty directory in `ZYMASE_SCREENSHOTS_DIR` to write PNG or JPEG
 *   files into; writing none fails the check. It runs in the checks' sandbox
 *   like any other check: no network but local ports, and it may write only
 *   the worktree's build output and the run's scratch directory
 *   (`checkWriteRules`), so it should keep its browser's profile and caches
 *   under `TMPDIR`. `allowMachLookup` (default `[]`) lists the macOS mach
 *   services its browser needs, in the form srt's `network.allowMachLookup`
 *   takes; only this command gets them, for its own run (`checkCommand` in
 *   lib/sandbox.mjs). The operator fills it in from the sandbox's violation
 *   lines in check-screenshots.log after a trial run: zymase ships no list of
 *   its own. The images are listed in the PR description (`evidence`) and
 *   attached to the PR (`prCreateArgs`).
 * - `rules`: a Markdown file of rules added to the session's prompt after the
 *   generic ones, for what a session in this repository must or must not do.
 *   It must exist when named (`loadConfig`). Only `zymase build`'s session
 *   gets it.
 *
 * A change to `.factory/config.json` or its rules file always escalates
 * (`escalationRules`).
 */
export const DEFAULT_CONFIG = /** @type {StationConfig} */ (
  Object.freeze({
    escalate: [],
    denyRead: [],
    checks: [],
    skipCommands: [],
    operatorSteps: null,
    screenshots: null,
    rules: null,
    rulesText: "",
  })
);

/** The names the station gives its own checks, which a configured check may not take. */
const BUILT_IN_CHECKS = ["lint", "typecheck", "test", "operator-steps", "screenshots"];

/**
 * A station config's JSON, validated: each field is optional, and a malformed
 * one throws an error naming it. `rulesText` is left empty; `loadConfig`
 * reads the rules file.
 * @param {string} text
 * @param {string} [source] the file, for the error messages
 * @returns {StationConfig}
 */
export function parseConfig(text, source = CONFIG_PATH) {
  /** @param {string} message */
  const fail = (message) => {
    throw new Error(`${source}: ${message}`);
  };
  /** @type {any} */
  let json;
  try {
    json = JSON.parse(text);
  } catch (e) {
    return fail(`not valid JSON (${/** @type {Error} */ (e).message})`);
  }
  if (json === null || typeof json !== "object" || Array.isArray(json)) fail("not a JSON object");
  const known = [
    "escalate",
    "denyRead",
    "checks",
    "skipCommands",
    "operatorSteps",
    "screenshots",
    "rules",
  ];
  for (const key of Object.keys(json))
    if (!known.includes(key)) fail(`unknown field "${key}" (known: ${known.join(", ")})`);
  const isText = (/** @type {unknown} */ v) => typeof v === "string" && v.trim() !== "";
  const isTexts = (/** @type {unknown} */ v) => Array.isArray(v) && v.every(isText);
  /** @param {string} name */
  const list = (name) => {
    const value = json[name] ?? [];
    if (!Array.isArray(value)) fail(`${name} must be an array`);
    return value;
  };
  /** @param {string} p */
  const relative = (p) => !p.startsWith("/") && !p.split("/").includes("..");

  const escalate = list("escalate").map((rule, i) => {
    if (!isText(rule?.kind)) fail(`escalate[${i}].kind must be a non-empty string`);
    if (!isTexts(rule.paths) || rule.paths.length === 0 || !rule.paths.every(relative))
      fail(`escalate[${i}].paths must be a non-empty array of repository-relative paths or globs`);
    return { kind: rule.kind, paths: [...rule.paths] };
  });
  const denyRead = list("denyRead");
  if (!isTexts(denyRead) || !denyRead.every(relative))
    fail("denyRead must be an array of repository-relative paths or globs");
  const checks = list("checks").map((check, i) => {
    if (!isText(check?.name) || !/^[\w-]+$/.test(check.name))
      fail(`checks[${i}].name must be a word, such as "config"`);
    if (BUILT_IN_CHECKS.includes(check.name))
      fail(`checks[${i}].name "${check.name}" is one of the station's own checks`);
    if (!isTexts(check.args) || check.args.length === 0)
      fail(
        `checks[${i}].args must be a non-empty array of strings, the words after the package manager's binary`,
      );
    if (check.readOnly !== undefined && typeof check.readOnly !== "boolean")
      fail(`checks[${i}].readOnly must be true or false`);
    return { name: check.name, args: [...check.args], readOnly: check.readOnly === true };
  });
  const skipCommands = list("skipCommands").map((skip, i) => {
    if (!isText(skip?.command) || /\s/.test(skip.command))
      fail(
        `skipCommands[${i}].command must be one word, the first after the package manager's binary`,
      );
    if (!isText(skip.reason)) fail(`skipCommands[${i}].reason must be a non-empty string`);
    return { command: skip.command, reason: skip.reason };
  });
  let operatorSteps = null;
  if (json.operatorSteps !== undefined && json.operatorSteps !== null) {
    const o = json.operatorSteps;
    if (!isText(o?.cmd) || !Array.isArray(o.args) || !o.args.every((a) => typeof a === "string"))
      fail("operatorSteps must be { cmd, args }: a command and its arguments");
    operatorSteps = { cmd: o.cmd, args: [...o.args] };
  }
  let screenshots = null;
  if (json.screenshots !== undefined && json.screenshots !== null) {
    const s = json.screenshots;
    if (
      typeof s !== "object" ||
      Array.isArray(s) ||
      Object.keys(s).some((k) => !["paths", "args", "allowMachLookup"].includes(k))
    )
      fail(
        "screenshots must be { paths, args, allowMachLookup? }: the paths of UI files, the words after the package manager's binary, and the mach services its browser needs",
      );
    if (!isTexts(s.paths) || s.paths.length === 0 || !s.paths.every(relative))
      fail("screenshots.paths must be a non-empty array of repository-relative paths or globs");
    if (!isTexts(s.args) || s.args.length === 0)
      fail(
        "screenshots.args must be a non-empty array of strings, the words after the package manager's binary",
      );
    const lookups = s.allowMachLookup ?? [];
    if (!isTexts(lookups))
      fail("screenshots.allowMachLookup must be an array of mach service names");
    screenshots = { paths: [...s.paths], args: [...s.args], allowMachLookup: [...lookups] };
  }
  let rules = null;
  if (json.rules !== undefined && json.rules !== null) {
    if (!isText(json.rules) || !relative(json.rules))
      fail("rules must be the repository-relative path of a Markdown file");
    rules = json.rules;
  }
  return {
    escalate,
    denyRead,
    checks,
    skipCommands,
    operatorSteps,
    screenshots,
    rules,
    rulesText: "",
  };
}

/**
 * The root of the git checkout that holds `dir`: the nearest directory, `dir`
 * or above it, with a `.git` entry (a directory, or a worktree's `.git`
 * file), as `git rev-parse --show-toplevel` finds it. Null outside a checkout.
 * @param {string} dir
 * @returns {string | null}
 */
export function checkoutRoot(dir) {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    if (existsSync(path.join(d, ".git"))) return d;
    if (path.dirname(d) === d) return null;
  }
}

/**
 * The station config of the repository at `repoRoot`: its
 * `.factory/config.json`, validated (`parseConfig`), with the text of its
 * rules file. The generic defaults alone (`DEFAULT_CONFIG`) when the file is
 * missing.
 * @param {string} repoRoot
 * @returns {StationConfig}
 */
export function loadConfig(repoRoot) {
  const file = path.join(repoRoot, CONFIG_PATH);
  if (!existsSync(file)) return DEFAULT_CONFIG;
  const config = parseConfig(readFileSync(file, "utf8"), CONFIG_PATH);
  if (!config.rules) return config;
  const rulesFile = path.join(repoRoot, config.rules);
  if (!existsSync(rulesFile))
    throw new Error(`${CONFIG_PATH}: rules names ${config.rules}, which does not exist`);
  return { ...config, rulesText: readFileSync(rulesFile, "utf8").trim() };
}

/** The terminal states a run ends in, exactly one per run. */
export const STATES = /** @type {const} */ (["PR_READY", "NO_OP", "ESCALATE", "RETRYABLE_FAILURE"]);

/** The task packet's sections, in the order of .github/ISSUE_TEMPLATE/factory.yml. */
export const REQUIRED_SECTIONS = [
  "What happens",
  "Why",
  "Suggested fix",
  "Scope",
  "Non-goals",
  "Reproduction",
  "Validation",
  "No-op rules",
  "Found by",
];
export const OPTIONAL_SECTIONS = ["Blocked by"];
/** Every section in the template's order: Blocked by sits before Found by. */
export const SECTION_ORDER = [...REQUIRED_SECTIONS.slice(0, -1), ...OPTIONAL_SECTIONS, "Found by"];

/**
 * Each section's description in the issue template (`issueTemplate`). A field's
 * id is its label in kebab-case, and it is required when the section is in
 * `REQUIRED_SECTIONS`.
 * @type {Record<string, string>}
 */
export const SECTION_DESCRIPTIONS = {
  "What happens": "The observed behaviour, from the user's or caller's point of view.",
  Why: "The cause, pointing at the code (file and route or function) and at the spec section that records the current behaviour.",
  "Suggested fix":
    "The code change, then the spec update and the e2e tests under `e2e/tests/` that check the behaviour that changes.",
  Scope:
    "The files and directories the change may touch, each as a path from the repository root in backticks (a directory may end in `/`; `*` and `**` work as in a glob), including tests and generated files. A run that changes a file outside them escalates, and a Scope with no path escalates without a session.",
  "Non-goals":
    "What must not change, including nearby problems to leave for another issue. Operator steps (`pnpm register-client` for a new app) are the operator's, after the PR and before the merge; the session does not run them, and their being pending is no reason to escalate.",
  Reproduction:
    "A command or test that fails on `main` today, and what it shows. For a new feature, the test that will prove it. The station runs its `pnpm` test, lint, typecheck and check commands in backticks after the change, and they must pass.",
  Validation:
    "The checks that prove it done, beyond lint, typecheck and test (which always run), for example a named `pnpm e2e` spec. The station runs the `pnpm` test, lint, typecheck and check commands written in backticks as plain words; `pnpm e2e` is left to CI.",
  "No-op rules":
    'When to stop without a change, for example "the reproduction passes on main" or "the fix needs a spec decision".',
  "Blocked by":
    "Issues that must be closed first, as `#123`, one per line. Leave empty when nothing blocks it.",
  "Found by":
    "What surfaced it (a test suite, a review, a user report) and the commit or session it came from.",
};

/**
 * The text of the factory issue template, `.github/ISSUE_TEMPLATE/factory.yml`,
 * made from `SECTION_ORDER`, `REQUIRED_SECTIONS` and `SECTION_DESCRIPTIONS`, so
 * the packet's sections are defined once. `zymase init` writes it, and
 * `zymase draft` gives the repository's copy to its session.
 * @returns {string}
 */
export function issueTemplate() {
  const fields = SECTION_ORDER.map((label) =>
    [
      "  - type: textarea",
      `    id: ${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
      "    attributes:",
      `      label: ${label}`,
      `      description: ${SECTION_DESCRIPTIONS[label]}`,
      ...(REQUIRED_SECTIONS.includes(label) ? ["    validations:", "      required: true"] : []),
    ].join("\n"),
  );
  return [
    "name: Factory task",
    "description: A bug or change written as a task packet, for `pnpm exec zymase build <issue>` to work on.",
    'labels: ["factory"]',
    "body:",
    "  - type: markdown",
    "    attributes:",
    "      value: |",
    "        The #1 sections, plus what a headless session needs in order to work alone and to",
    "        stop without a change when it should. `zymase build` reads the sections by heading and",
    "        escalates when a required one is empty, so write each as if no one can be asked.",
    ...fields,
    "",
  ].join("\n");
}

/**
 * The textarea fields of an issue template's text, in order: each one's label
 * and whether it is required.
 * @param {string} text
 * @returns {{ label: string, required: boolean }[]}
 */
export function templateSections(text) {
  return text
    .split("  - type: textarea")
    .slice(1)
    .map((field) => ({
      label: (/^ {6}label: (.+)$/m.exec(field)?.[1] ?? "").trim(),
      required: /required: true/.test(field),
    }));
}

/** What GitHub's issue forms write for an optional field left empty. */
const NO_RESPONSE = "_No response_";

/**
 * The issue body's sections by heading (## or ###, as written by hand or by
 * an issue form), with the text under each heading trimmed, and the headings
 * that appear more than once. Headings are matched without regard to case. A
 * line inside a fenced code block (``` or ~~~) is never a heading; it belongs
 * to the section around it. A repeated heading keeps the text under its first
 * appearance.
 * @param {string} body
 * @returns {{ sections: Map<string, string>, repeated: string[] }}
 */
export function scanSections(body) {
  /** @type {Map<string, string>} */
  const sections = new Map();
  /** @type {Set<string>} */
  const repeated = new Set();
  let current = null;
  let lines = [];
  /** @type {string | null} */
  let fence = null;
  const flush = () => {
    if (current === null) return;
    if (sections.has(current)) repeated.add(current);
    else sections.set(current, lines.join("\n").trim());
  };
  for (const line of body.replace(/\r\n/g, "\n").split("\n")) {
    const opener = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence !== null) {
      if (
        opener &&
        opener[1][0] === fence[0] &&
        opener[1].length >= fence.length &&
        !line.trim().slice(opener[1].length).trim()
      )
        fence = null;
    } else if (opener) {
      fence = opener[1];
    } else {
      const heading = /^#{2,3}\s+(.+?)\s*#*\s*$/.exec(line);
      if (heading) {
        flush();
        current = heading[1].toLowerCase();
        lines = [];
        continue;
      }
    }
    if (current !== null) lines.push(line);
  }
  flush();
  return { sections, repeated: [...repeated] };
}

/**
 * The issue body's sections by heading, as `scanSections` reads them.
 * @param {string} body
 * @returns {Map<string, string>}
 */
export function parseSections(body) {
  return scanSections(body).sections;
}

/**
 * The task packet in an issue body: each section's text by its template
 * name, an empty string where it is missing or left as "_No response_", the
 * names of the required sections that are empty, and the names of the
 * template's sections that appear more than once (the station escalates on
 * those, since a reviewer may read one copy and the station another).
 * @param {string} body
 */
export function readPacket(body) {
  const { sections, repeated } = scanSections(body);
  /** @type {Record<string, string>} */
  const packet = {};
  for (const name of [...REQUIRED_SECTIONS, ...OPTIONAL_SECTIONS]) {
    const text = sections.get(name.toLowerCase()) ?? "";
    packet[name] = text === NO_RESPONSE ? "" : text;
  }
  const missing = REQUIRED_SECTIONS.filter((name) => !packet[name]);
  const repeatedSections = SECTION_ORDER.filter((name) => repeated.includes(name.toLowerCase()));
  return { packet, missing, repeated: repeatedSections };
}

/**
 * The issue numbers in a "Blocked by" section: every `#123`, and every issue
 * URL in this repository.
 * @param {string} text
 * @param {string} repo the repository as `owner/name`
 * @returns {number[]}
 */
export function blockers(text, repo) {
  const found = new Set();
  for (const m of text.matchAll(/(?:^|[^\w/])#(\d+)\b/g)) found.add(Number(m[1]));
  const escaped = repo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const m of text.matchAll(new RegExp(`github\\.com/${escaped}/issues/(\\d+)`, "g")))
    found.add(Number(m[1]));
  return [...found].sort((a, b) => a - b);
}

/** The text of each span in backticks. */
function codeSpans(text) {
  return [...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1].trim());
}

/** The extensions that make a span with no `/` a file at the root, such as `README.md`, and not code such as `Schema.prompt`. */
const FILE_EXTENSION =
  /\.(c?js|mjs|mts|tsx?|jsx|json|jsonc|ya?ml|toml|md|css|html|sql|sh|txt|lock)$/;

/**
 * The paths in a Scope section: each span in backticks made only of path
 * characters, with a `/` (a leading `./` included) or a known file
 * extension, or naming a file or directory that `exists` finds, relative to
 * the repository root. A directory
 * may end in `/`, and `*` and `**` work as in a glob. Spans such as
 * `app.all("/api/auth/*")`, `GET /sign-in` or `disabledPaths` (unless the
 * repository has such a file) are not paths.
 * @param {string} text
 * @param {(path: string) => boolean} [exists] whether a bare name, such as `lib` or `Makefile`, is in the repository; by default none is
 * @returns {string[]}
 */
export function scopePaths(text, exists = () => false) {
  const found = codeSpans(text).flatMap((span) => {
    const s = span.replace(/^\.\//, "");
    if (!/^[\w.@*-]+(\/[\w.@*-]*)*$/.test(s) || /^\.+$/.test(s)) return [];
    const named =
      span.startsWith("./") ||
      s.includes("/") ||
      FILE_EXTENSION.test(s) ||
      (!s.includes("*") && exists(s));
    return named ? [s] : [];
  });
  return [...new Set(found)];
}

/**
 * A `scopePaths` `exists` that looks in the checkout at `root`.
 * @param {string} root
 * @returns {(path: string) => boolean}
 */
export const pathIn = (root) => (p) => existsSync(path.join(root, p));

/**
 * The Scope paths too broad for the Scope check to mean anything: a glob that
 * begins with `*` or `**`, which matches a file in every directory. The
 * station escalates a packet whose Scope names one, before any session, and
 * `zymase check` warns about it.
 * @param {string[]} paths as `scopePaths` gives them
 * @returns {string[]}
 */
export function broadScopePaths(paths) {
  return paths.filter((p) => p.startsWith("*"));
}

/**
 * The Scope paths that cover the station's own machinery as a whole:
 * `.github/`, `.claude/` or `.factory/`, or a top-level directory the
 * config's `escalate` names whole (bobnet's `scripts/`). A change there
 * escalates anyway, so `zymase check` warns that such a Scope cannot
 * produce a PR_READY run.
 * @param {string[]} paths as `scopePaths` gives them
 * @param {StationConfig} [config]
 * @returns {string[]}
 */
export function machineryScopePaths(paths, config = DEFAULT_CONFIG) {
  const dirs = [
    ".github",
    ".claude",
    ".factory",
    ...config.escalate
      .flatMap((rule) => rule.paths)
      .filter((p) => /^[^*/]+\/$/.test(p))
      .map((p) => p.slice(0, -1)),
  ];
  return paths.filter((p) => dirs.includes(p.replace(/\/(\*\*)?$/, "")));
}

/**
 * The other Scope paths a change to which always escalates, grouped by the
 * kind of the first rule that matches them, in rule order. Each path is
 * tested as written against the station's own rules (`escalationRules`, the
 * config's `escalate` included, then the lockfile's `dependencies` rule), so
 * `zymase check` and the station cannot drift apart. A path
 * `machineryScopePaths` returns is left out, as check warns about it
 * already. A `package.json` (at any depth) no rule matches comes under the
 * kind `package.json`: it escalates only when its scripts, `bin`, dependency
 * fields, the package manager's field, `eslintConfig` or `jest` change.
 * @param {string[]} paths as `scopePaths` gives them
 * @param {StationConfig} [config]
 * @param {PackageManager} [packageManager]
 * @returns {{ kind: string, paths: string[] }[]}
 */
export function escalatingScopePaths(paths, config = DEFAULT_CONFIG, packageManager = PNPM) {
  const machinery = machineryScopePaths(paths, config);
  const rules = [
    ...escalationRules(config, packageManager),
    lockfileRule(packageManager),
    { kind: "package.json", test: (/** @type {string} */ f) => /(^|\/)package\.json$/.test(f) },
  ];
  const kinds = [...new Set(rules.map((r) => r.kind))];
  return kinds
    .map((kind) => ({
      kind,
      paths: paths.filter(
        (p) => !machinery.includes(p) && rules.find((r) => r.test(p))?.kind === kind,
      ),
    }))
    .filter((group) => group.paths.length > 0);
}

/**
 * Whether a changed file lies within one of the Scope's paths: the file
 * itself, a file under a directory, or a match for a glob.
 * @param {string} file relative to the repository root
 * @param {string[]} paths as `scopePaths` gives them
 */
export function inScope(file, paths) {
  return paths.some((p) => {
    if (p.includes("*")) return globPattern(p).test(file);
    const dir = p.endsWith("/") ? p : `${p}/`;
    return file === p || file.startsWith(dir);
  });
}

/**
 * Whether a run takes screenshots: true when the config names a screenshots
 * command and one of the branch's changed files matches one of its `paths`,
 * as a Scope path matches (`inScope`).
 * @param {string[]} files the changed files, relative to the repository root
 * @param {StationConfig} config
 */
export function screenshotsWanted(files, config) {
  const shots = config.screenshots;
  return Boolean(shots) && files.some((f) => inScope(f, shots?.paths ?? []));
}

/**
 * Whether two Scopes overlap: some path of one lies within a path of the
 * other, in either direction (`inScope()`), so the two packets' builds may
 * change the same file. A glob is compared by its literal prefix before the
 * first `*`, so the answer errs towards overlap: `lib/ui-*.mjs` overlaps
 * `lib/ui-server.mjs`, `lib/` and `lib/ui-other.css`, and a glob that begins
 * with `*` overlaps everything. Every path counts, files that nearly every
 * packet names (such as `CHANGELOG.md`) included; there is no exemption
 * list. `zymase ui`'s build queue (lib/ui-queue.mjs) holds an approved build
 * while its Scope overlaps a running build's or an open factory PR's.
 * @param {string[]} a as `scopePaths` gives them
 * @param {string[]} b as `scopePaths` gives them
 */
export function scopesOverlap(a, b) {
  return a.some((p) => b.some((q) => pathsOverlap(p, q)));
}

/**
 * Whether two Scope paths overlap, as `scopesOverlap` judges it.
 * @param {string} p
 * @param {string} q
 */
function pathsOverlap(p, q) {
  const literal = (/** @type {string} */ s) => (s.includes("*") ? s.slice(0, s.indexOf("*")) : s);
  const lp = literal(p);
  const lq = literal(q);
  const globP = lp !== p;
  const globQ = lq !== q;
  if (!globP && !globQ) return inScope(p, [q]) || inScope(q, [p]);
  // A glob's literal prefix may end inside a name (`lib/ui-`), so it is a string prefix.
  if (globP && globQ) return lp.startsWith(lq) || lq.startsWith(lp);
  const [prefix, other] = globP ? [lp, q] : [lq, p];
  return other.startsWith(prefix) || inScope(prefix, [other]);
}

/**
 * A glob as a regular expression: `**` and a slash match any number of
 * directories, `**` alone anything, and `*` anything but a slash.
 */
function globPattern(glob) {
  const tokens = {
    "**/": "(?:.*/)?",
    "**": ".*",
    "*": "[^/]*",
  };
  const body = glob
    .split(/(\*\*\/|\*\*|\*)/)
    .map((part) => tokens[part] ?? part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join("");
  return new RegExp(`^${body}${glob.endsWith("/") ? ".*" : ""}$`);
}

/** The package scripts a packet may name for the station to run: tests, lint, typecheck and checks. */
const RUNNABLE_SCRIPT = /^(test(:[\w-]+)?|lint|typecheck(:[\w-]+)?)$/;
/** The test runners a packet may name for the station to run, when the root package.json depends on one. */
const TEST_RUNNERS = ["vitest", "jest"];
/** The station's own checks, which a packet command repeats when it runs one at the root with no arguments. */
const STATION_SCRIPTS = ["lint", "typecheck", "test"];

/**
 * The tools a packet may name for the station to run through `pnpm exec` or
 * `pnpm <tool>` in a repository: `vitest` and `jest` when the root
 * package.json lists it in `dependencies` or `devDependencies`, and `tsc`
 * always.
 * @param {string | null} rootPackageJson the root package.json's text, or null when there is none
 * @returns {string[]}
 */
export function runnableTools(rootPackageJson) {
  /** @type {Record<string, unknown>} */
  let json = {};
  try {
    json = rootPackageJson === null ? {} : JSON.parse(rootPackageJson);
  } catch {
    // Not valid JSON: no test runner is known to be there.
  }
  const depends = (/** @type {string} */ name) =>
    ["dependencies", "devDependencies"].some((field) => {
      const deps = json?.[field];
      return deps !== null && typeof deps === "object" && Object.hasOwn(deps, name);
    });
  return [...TEST_RUNNERS.filter(depends), "tsc"];
}

/**
 * The `pnpm` commands in backticks in a Reproduction or Validation section,
 * sorted into those the station runs and those it leaves to the session, CI
 * or the operator, with why. The station runs a command only when it is
 * plain words (no quotes, pipes, redirects, variables, `<placeholders>` or
 * an ellipsis, `…` or `...`)
 * and runs a test, lint, typecheck or configured check's script (the
 * config's `checks`), at the root or under `--filter <package>`, or one of
 * `tools` (as `runnableTools` gives them: `tsc`, and `vitest` or `jest` when
 * the root package.json depends on it), directly or through `exec`. One that
 * repeats a station check at the root is left out, as already run, and so is
 * one whose first word after `pnpm` the config's `skipCommands` names. The
 * binary (`pnpm`) and the workspace flags (`--filter`, `-F`) are
 * `packageManager`'s.
 * @param {string} text
 * @param {StationConfig} [config]
 * @param {PackageManager} [packageManager]
 * @param {string[]} [tools] `tsc` alone when none are given
 * @returns {{ run: string[][], skipped: { command: string, why: string }[] }}
 */
export function packetCommands(
  text,
  config = DEFAULT_CONFIG,
  packageManager = PNPM,
  tools = runnableTools(null),
) {
  /** @type {string[][]} */
  const run = [];
  /** @type {{ command: string, why: string }[]} */
  const skipped = [];
  const seen = new Set();
  const bin = packageManager.bin.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  for (const span of codeSpans(text)) {
    if (!new RegExp(`^${bin}\\s`).test(span)) continue;
    const command = span.replace(/\s+/g, " ");
    if (seen.has(command)) continue;
    seen.add(command);
    const why = unrunnable(command, config, packageManager, tools);
    if (why) skipped.push({ command, why });
    else run.push(command.split(" ").slice(1));
  }
  return { run, skipped };
}

/** A configured check's words after `pnpm`, without a leading `run`: its script and arguments. */
const checkScriptWords = (/** @type {{ args: string[] }} */ check) =>
  check.args[0] === "run" ? check.args.slice(1) : check.args;

/**
 * Why the station does not run a `pnpm` command from a packet, or null when it does.
 * @param {string} command
 * @param {StationConfig} config
 * @param {PackageManager} packageManager
 * @param {string[]} tools the tools it runs directly or through `exec`
 */
function unrunnable(command, config, packageManager, tools) {
  // An ellipsis (`…` or a `...` word) stands for arguments the packet leaves out.
  if (/[|;&$<>`'"\\(){}*?~…]/.test(command) || /(^|\s)\.\.\.(\s|$)/.test(command))
    return "not plain words: it has shell syntax, quotes or a placeholder";
  const words = command.split(" ").slice(1);
  const flags = packageManager.workspaceFlags;
  let filtered = false;
  while (flags.includes(words[0])) {
    if (!words[1]) return `a ${flags[0]} with no package`;
    words.splice(0, 2);
    filtered = true;
  }
  const [first = "", second = ""] = words;
  const skip = config.skipCommands.find((s) => s.command === first);
  if (skip) return skip.reason;
  const tool = first === packageManager.exec ? second : first;
  if (tools.includes(tool)) return null;
  const scriptWords = first === packageManager.run ? words.slice(1) : words;
  const script = scriptWords[0] ?? "";
  const check = config.checks.find((c) => checkScriptWords(c)[0] === script);
  if (!RUNNABLE_SCRIPT.test(script) && !check)
    return "not a test, lint, typecheck or check the station runs";
  if (!filtered && check)
    return `one of the station's own checks (${checkScriptWords(check).join(" ")})`;
  if (!filtered && scriptWords.length === 1 && STATION_SCRIPTS.includes(script))
    return "one of the station's own checks";
  return null;
}

/**
 * A bundle ID's short form, its first 8 hex characters (`id8`), which branch
 * and worktree names carry; "" without an ID.
 * @param {string | null | undefined} bundle
 */
export function shortBundleId(bundle) {
  if (!bundle) return "";
  return bundle
    .toLowerCase()
    .replace(/[^0-9a-f]/g, "")
    .slice(0, 8);
}

/**
 * The branch a run works on: `factory/<n>-<id8>-<slug>`, with the first 8 hex
 * characters of the run's bundle ID, or `factory/<n>-<slug>` without one. The
 * `factory/` prefix is the station's alone (CLAUDE.md's branches are `feat/`,
 * `fix/` and `refactor/`), so `--force` never touches a branch a person made.
 * @param {{ number: number, title: string }} issue
 * @param {string | null} [bundle] the run's bundle ID
 */
export function branchName(issue, bundle = null) {
  const slug =
    issue.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .split("-")
      .slice(0, 6)
      .join("-") || "task";
  const id8 = shortBundleId(bundle);
  return `factory/${issue.number}-${id8 ? `${id8}-` : ""}${slug}`;
}

/**
 * The name of a run's worktree directory under `.claude/worktrees/`:
 * `factory-<n>-<id8>`, or `factory-<n>` without a bundle ID.
 * @param {number} number
 * @param {string | null} [bundle]
 */
export function worktreeName(number, bundle = null) {
  const id8 = shortBundleId(bundle);
  return `factory-${number}${id8 ? `-${id8}` : ""}`;
}

/**
 * The worktree directories an earlier run of this issue may have left, from
 * `names` (the entries of `.claude/worktrees/`): `factory-<n>`, from before
 * worktrees carried a bundle ID, and `factory-<n>-…`, so `factory-123` is not
 * issue 12's.
 * @param {number} number
 * @param {string[]} names
 */
export function earlierWorktrees(number, names) {
  const own = new RegExp(`^factory-${number}(-.+)?$`);
  return names.filter((name) => own.test(name));
}

/**
 * The branches an earlier run of this issue may have left: those named
 * `factory/<n>-…` for exactly this issue number, with or without a bundle ID
 * after the number, so `factory/26-x` and `factory/2670-x` are not issue 267's.
 * @param {number} number
 * @param {string[]} branches branch names, as `git branch --list --format=%(refname:short)` prints them
 */
export function earlierBranches(number, branches) {
  const own = new RegExp(`^factory/${number}-.`);
  return branches.map((b) => b.trim()).filter((b) => own.test(b));
}

/**
 * What an earlier run of issue `number` left in `repoRoot`, which `build`
 * refuses to start over without --force: its worktrees in
 * `.claude/worktrees/` (full paths, as `earlierWorktrees` names them), and its
 * local branches (`earlierBranches`, and the `factory/` branch checked out in
 * each of those worktrees: a branch with any other name is the operator's,
 * and is never named, so `--force` never deletes it).
 * @param {string} repoRoot
 * @param {number} number
 * Its git calls run without blocking the event loop.
 * @returns {Promise<{ worktrees: string[], branches: string[] }>}
 */
export async function earlierRunLeftovers(repoRoot, number) {
  /** @param {string[]} args @param {string} [cwd] */
  const git = async (args, cwd = repoRoot) =>
    (await promisify(execFile)("git", args, { cwd, encoding: "utf8" })).stdout;
  const worktreesDir = path.join(repoRoot, ".claude", "worktrees");
  const worktrees = existsSync(worktreesDir)
    ? earlierWorktrees(number, readdirSync(worktreesDir)).map((name) =>
        path.join(worktreesDir, name),
      )
    : [];
  const branches = earlierBranches(
    number,
    (await git(["branch", "--list", "--format=%(refname:short)"])).split("\n"),
  );
  for (const dir of worktrees) {
    try {
      const checkedOut = (await git(["rev-parse", "--abbrev-ref", "HEAD"], dir)).trim();
      if (checkedOut.startsWith("factory/") && !branches.includes(checkedOut))
        branches.push(checkedOut);
    } catch {
      // Not a working git checkout; `git worktree remove --force` still clears it.
    }
  }
  return { worktrees, branches };
}

/**
 * Quotes a value for a POSIX shell (sh, bash, zsh) so it is passed as exactly one
 * argument: wrapped in single quotes, with each embedded `'` written as `'\''`.
 * @param {string} value
 */
export function shellQuote(value) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/**
 * The run's PR title: the subject of its only commit, or else the issue's title.
 * @param {{ commits: string[], issueTitle: string }} run `commits` as `<sha> <subject>`
 */
export function prTitle({ commits, issueTitle }) {
  return commits.length === 1 ? commits[0].replace(/^\S+ /, "") : issueTitle;
}

/** The comment `factory --force --post` closes an earlier run's PR with. */
export const SUPERSEDED_COMMENT = "Superseded by a new factory run.";

/**
 * The arguments to `gh` with which `zymase build --post` opens a run's PR
 * against main: with `--draft` when `draft` is true (an ESCALATE run with
 * commits), and without it (ready for review, not auto-merged) when false (a
 * PR_READY run). Each file in `attach` (the run's screenshots) is attached
 * to the PR with `--attach <file>`, after `--body-file`; with none, the
 * arguments are the same as without `attach`.
 * @param {{ repo: string, branch: string, title: string, bodyFile: string, draft: boolean, attach?: string[] }} pr
 * @returns {string[]}
 */
export function prCreateArgs({ repo, branch, title, bodyFile, draft, attach = [] }) {
  return [
    "pr",
    "create",
    "-R",
    repo,
    ...(draft ? ["--draft"] : []),
    "--base",
    "main",
    "--head",
    branch,
    "--title",
    title,
    "--body-file",
    bodyFile,
    ...attach.flatMap((file) => ["--attach", file]),
  ];
}

/**
 * One shell line that pushes the run's branch and opens its PR, joined by
 * `&&` with every value quoted by `shellQuote`. The PR is a draft (`--draft`)
 * unless `draft` is false (a PR_READY run), when it opens ready for review. With
 * `force` (a `--force` run that found an earlier run's PRs or remote branches)
 * it first closes each PR in `supersedes`, pushes with `--force-with-lease`, and
 * after the new PR deletes each remote branch in `deleteBranches`.
 * @param {{ worktree: string, branch: string, repo: string, title: string, bodyFile: string, draft?: boolean, force?: boolean, supersedes?: number[], deleteBranches?: string[] }} run
 */
export function publishCommand({
  worktree,
  branch,
  repo,
  title,
  bodyFile,
  draft = true,
  force = false,
  supersedes = [],
  deleteBranches = [],
}) {
  const q = shellQuote;
  return [
    ...supersedes.map(
      (n) => `gh pr close ${q(String(n))} -R ${q(repo)} --comment ${q(SUPERSEDED_COMMENT)}`,
    ),
    `git -C ${q(worktree)} push${force ? " --force-with-lease" : ""} -u origin ${q(branch)}`,
    `gh pr create -R ${q(repo)}${draft ? " --draft" : ""} --head ${q(branch)} --title ${q(title)} --body-file ${q(bodyFile)}`,
    ...deleteBranches.map((b) => `git -C ${q(worktree)} push origin --delete ${q(b)}`),
  ].join(" && ");
}

/**
 * Files whose change is a change of what "the checks pass" means or of how
 * agents work, which a human looks at before the PR goes further, in any
 * repository: CI, the Claude Code settings the station's sessions load and
 * the files that tell agents how to work, the lint, type and test
 * configuration (with the package manager's workspace and configuration
 * files), and the station's own config. A repository adds its own
 * (deploy configuration, migrations, test harness) in its config's
 * `escalate`. A spec change goes with the code that changes the behaviour,
 * and the reviewer reads both in the PR.
 * Each rule's `examples` name its files for the drafting session's prompt
 * (`escalatingSummary`).
 * @param {PackageManager} packageManager
 * @returns {EscalationRule[]}
 */
const escalating = (packageManager) => [
  {
    kind: "CI",
    examples: [".github/"],
    test: (/** @type {string} */ f) => f.startsWith(".github/"),
  },
  {
    kind: "station or agent settings",
    examples: [".claude/", "CLAUDE.md", ".mcp.json"],
    test: (/** @type {string} */ f) =>
      /(^|\/)\.claude\//.test(f) || /(^|\/)CLAUDE\.md$/.test(f) || f === ".mcp.json",
  },
  {
    kind: "lint, type or test configuration",
    examples: [
      "biome.json",
      ".gitignore",
      "vitest*.config.*",
      "tsconfig*.json",
      "playwright*.config.*",
      "eslint.config.*",
      ".eslintrc*",
      "jest.config.*",
      ".nvmrc",
      ...packageManager.configFiles,
    ],
    test: (/** @type {string} */ f) =>
      /(^|\/)biome\.jsonc?$/.test(f) ||
      // Biome reads the ignore files (vcs.useIgnoreFile), so one can take files out of lint.
      /(^|\/)\.gitignore$/.test(f) ||
      /(^|\/)vitest[^/]*\.config\.[cm]?[jt]s$/.test(f) ||
      /(^|\/)tsconfig[^/]*\.json$/.test(f) ||
      /(^|\/)playwright[^/]*\.config\.[cm]?[jt]s$/.test(f) ||
      /(^|\/)eslint\.config\.[cm]?[jt]s$/.test(f) ||
      /(^|\/)\.eslintrc(\.\w+)?$/.test(f) ||
      /(^|\/)jest\.config\.([cm]?[jt]s|json)$/.test(f) ||
      [".nvmrc", ...packageManager.configFiles].includes(f),
  },
];

/**
 * The rule that a change to the package manager's lockfile escalates, as a
 * change of dependencies. `escalatingChanges` adds the `package.json`
 * dependency fields to it, and `escalatingScopePaths` uses it as it is.
 * @param {PackageManager} packageManager
 * @returns {EscalationRule}
 */
const lockfileRule = (packageManager) => ({
  kind: "dependencies",
  examples: [packageManager.lockfile],
  test: (f) => f === packageManager.lockfile,
});

/**
 * The kinds of file whose change always escalates a run, each with its
 * example files, for the drafting session's prompt: `config`'s `escalate`
 * rules, the generic ones (`escalating`), the station config, the lockfile
 * and a `package.json`'s scripts, dependencies and lint or test fields. Built
 * from the rules themselves, so the prompt and the station cannot drift apart.
 * @param {StationConfig} [config]
 * @param {PackageManager} [packageManager]
 */
export function escalatingSummary(config = DEFAULT_CONFIG, packageManager = PNPM) {
  const code = (/** @type {string} */ s) => `\`${s}\``;
  return [...escalationRules(config, packageManager), lockfileRule(packageManager)]
    .map(({ kind, examples }) => `${kind} (${examples.map(code).join(", ")})`)
    .concat(
      `a ${code("package.json")} whose scripts, ${code("bin")}, dependencies, ${code("eslintConfig")} or ${code("jest")} change`,
    )
    .join("; ");
}

/**
 * The escalation rules for a repository: its config's `escalate` rules
 * first, in their order, then the generic ones (`escalating`) and the
 * station's own config and rules file. A configured rule of the same kind as
 * a generic one joins it, so its files are listed in one group.
 * @param {StationConfig} config
 * @param {PackageManager} packageManager
 * @returns {EscalationRule[]}
 */
function escalationRules(config, packageManager) {
  /** @type {EscalationRule[]} */
  const generic = [
    ...escalating(packageManager),
    {
      kind: "station config",
      examples: [CONFIG_PATH, ...(config.rules ? [config.rules] : [])],
      test: (/** @type {string} */ f) => f === CONFIG_PATH || f === config.rules,
    },
  ];
  /** @type {EscalationRule[]} */
  const rules = [];
  for (const rule of [
    ...config.escalate.map(({ kind, paths }) => ({
      kind,
      examples: paths,
      test: (/** @type {string} */ f) => inScope(f, paths),
    })),
    ...generic,
  ]) {
    const same = rules.find((r) => r.kind === rule.kind);
    if (!same) rules.push({ ...rule });
    else {
      const before = same.test;
      same.test = (f) => before(f) || rule.test(f);
      same.examples = [...same.examples, ...rule.examples];
    }
  }
  return rules;
}

/**
 * The package.json fields that name a workspace package's dependencies, and
 * the package manager's own field, which says which of them may run install
 * scripts.
 * @param {PackageManager} packageManager
 */
const dependencyFields = (packageManager) => [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
  packageManager.dependencyField,
];

/** The package.json fields that name commands: what `pnpm run`, `pnpm test` and the station's checks run. */
const SCRIPT_FIELDS = ["scripts", "bin"];

/** The package.json fields that configure a linter or test runner: ESLint's `eslintConfig` and Jest's `jest`. */
const CONFIG_FIELDS = ["eslintConfig", "jest"];

/**
 * Whether any of `fields` of a package.json differs between two versions of
 * the file, compared as parsed JSON with keys sorted. Either text is null
 * when the file is absent at that end, so an added or deleted file counts
 * when it has any of the fields. A version that is not valid JSON counts as a
 * change, for a human to look at.
 * @param {string[]} fields
 * @param {string | null} before
 * @param {string | null} after
 */
function fieldsChanged(fields, before, after) {
  try {
    if (before !== null) JSON.parse(before);
    if (after !== null) JSON.parse(after);
  } catch {
    return true;
  }
  /** @param {unknown} value */
  const sorted = (value) =>
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? Object.keys(value)
          .sort()
          .map((k) => [k, sorted(/** @type {Record<string, unknown>} */ (value)[k])])
      : value;
  const pick = (/** @type {string | null} */ text) => {
    const json = text === null ? {} : JSON.parse(text);
    return JSON.stringify(
      fields.map((field) => (json[field] === undefined ? null : sorted(json[field]))),
    );
  };
  return pick(before) !== pick(after);
}

/**
 * Whether a package.json's dependency fields (and the package manager's
 * field, pnpm's `pnpm`, which says which dependencies may run install
 * scripts) differ between two versions of the file.
 * @param {string | null} before
 * @param {string | null} after
 * @param {PackageManager} [packageManager]
 */
export function dependenciesChanged(before, after, packageManager = PNPM) {
  return fieldsChanged(dependencyFields(packageManager), before, after);
}

/**
 * Whether a package.json's `scripts` or `bin` differ between two versions of
 * the file: the commands `pnpm run test` and the station's other checks run.
 * @param {string | null} before
 * @param {string | null} after
 */
export function scriptsChanged(before, after) {
  return fieldsChanged(SCRIPT_FIELDS, before, after);
}

/**
 * Whether a package.json's `eslintConfig` or `jest` field differs between two
 * versions of the file: the lint and test configuration it holds.
 * @param {string | null} before
 * @param {string | null} after
 */
export function configFieldsChanged(before, after) {
  return fieldsChanged(CONFIG_FIELDS, before, after);
}

/** A test or spec file, by name: `*.test.*` or `*.spec.*`. */
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;

/**
 * A call that skips, focuses or postpones tests, in vitest, Playwright or
 * Jest: `.skip(`, `.only(`, `.todo(`, `.fixme(`, `.skipIf(`, `.runIf(`, and
 * Jest's `xit(`, `xtest(`, `xdescribe(`, `fit(` and `fdescribe(`.
 */
const WEAKENING_CALL =
  /\.(skip|only|todo|fixme|skipIf|runIf)\s*\(|(^|[^\w.$])(xit|xtest|xdescribe|fit|fdescribe)\s*\(/;
/** `node:test`'s options object that skips, focuses or postpones a test: `{ skip: … }`, `{ only: … }`, `{ todo: … }`. */
const WEAKENING_OPTIONS = /\{\s*(skip|only|todo)\s*:/;

/**
 * How a branch weakens the test suite: test files it deletes, and lines it
 * adds to test files that skip, focus or postpone tests. A test that is
 * loosened in place is not found here; the prompt forbids it and a human
 * reads the diff.
 * @param {{ deleted: string[], added: { file: string, line: string }[] }} diff
 *   `deleted` the deleted files; `added` each line the branch adds, with its file
 * @returns {string[]} one entry per finding, such as `deletes a.test.ts` or `adds "it.skip(…)" to a.test.ts`
 */
export function weakenedTests({ deleted, added }) {
  return [
    ...deleted.filter((f) => TEST_FILE.test(f)).map((f) => `deletes ${f}`),
    ...added
      .filter(
        ({ file, line }) =>
          TEST_FILE.test(file) && (WEAKENING_CALL.test(line) || WEAKENING_OPTIONS.test(line)),
      )
      .map(({ file, line }) => `adds ${JSON.stringify(line.trim())} to ${file}`),
  ];
}

/**
 * A lint suppression directive, whichever linter the repository uses, at the
 * start of a comment's text (see `commentTexts`): Biome's `biome-ignore` (with
 * `-all`, `-start`, `-end`), and ESLint's `eslint-disable` (with `-line`,
 * `-next-line`, and as a block comment).
 */
const LINT_SUPPRESSION = /^(biome-ignore|eslint-disable)/;
/**
 * A TypeScript type-check suppression directive at the start of a comment's
 * text: `@ts-` followed by `ignore`, `expect-error` or `nocheck`.
 */
const TYPE_SUPPRESSION = /^@ts-(ignore|expect-error|nocheck)/;
/** A TypeScript file, where `TYPE_SUPPRESSION` applies. */
const TYPESCRIPT_FILE = /\.[cm]?tsx?$/;
/** A comment opener: `//` (or `///`), `/*` (with any extra `*`, as in `/**` or JSX's `{/*`), or `<!--`. */
const COMMENT_OPENER = /^(\/\/+|\/\*+|<!--)/;

/**
 * The text of each comment that opens on a line, from just after its opener
 * and any whitespace, for `suppressedLint`. A line-level heuristic, not a
 * tokenizer: it skips `"…"`, `'…'` and `` `…` `` strings on the line (with
 * escaped quotes respected), so a string that holds `//` opens no comment,
 * and it knows nothing of strings or comments that span lines.
 * @param {string} line
 * @returns {string[]}
 */
function commentTexts(line) {
  /** @type {string[]} */
  const texts = [];
  let quote = "";
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = "";
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      continue;
    }
    const opener = COMMENT_OPENER.exec(line.slice(i));
    if (!opener) continue;
    const start = i + opener[0].length;
    texts.push(line.slice(start).trimStart());
    if (opener[0].startsWith("//")) break;
    const close = opener[0] === "<!--" ? "-->" : "*/";
    const end = line.indexOf(close, start);
    if (end < 0) break;
    i = end + close.length - 1;
  }
  return texts;
}

/**
 * The lines a branch adds that switch a lint rule or the type check off: a
 * comment whose text starts with a Biome or ESLint suppression directive
 * (`LINT_SUPPRESSION`) in any file but Markdown (where the words are prose),
 * and one whose text starts with a `@ts-` directive (`TYPE_SUPPRESSION`) in a
 * TypeScript file, where the leading `*` of a block-comment line also opens
 * the text, as TypeScript reads it. The comment may follow code on the line,
 * as in `foo(); // eslint-disable-line no-console`. Prose that mentions a
 * directive later in a comment, in backticks or in a string literal does not
 * count.
 * @param {{ added: { file: string, line: string }[] }} diff as `diffFacts` gives it
 * @returns {string[]} one entry per line, such as `adds "// biome-ignore …" to a.ts`
 */
export function suppressedLint({ added }) {
  return added
    .filter(({ file, line }) => {
      const texts = commentTexts(line);
      if (!/\.md$/.test(file) && texts.some((t) => LINT_SUPPRESSION.test(t))) return true;
      if (!TYPESCRIPT_FILE.test(file)) return false;
      const lead = /^\s*\*(?!\/)\s*/.exec(line);
      if (lead) texts.push(line.slice(lead[0].length));
      return texts.some((t) => TYPE_SUPPRESSION.test(t));
    })
    .map(({ file, line }) => `adds ${JSON.stringify(line.trim())} to ${file}`);
}

/**
 * The deleted files and the added lines in a unified diff (`git diff
 * --no-renames -U0`), for `weakenedTests`.
 * @param {string} diff
 * @returns {{ deleted: string[], added: { file: string, line: string }[] }}
 */
export function diffFacts(diff) {
  /** @type {string[]} */
  const deleted = [];
  /** @type {{ file: string, line: string }[]} */
  const added = [];
  let file = "";
  let from = "";
  for (const line of diff.split("\n")) {
    if (line.startsWith("diff --git ")) {
      file = "";
      from = "";
    } else if (line.startsWith("--- ")) {
      from = line.slice(4).replace(/^a\//, "");
    } else if (line.startsWith("+++ ")) {
      const to = line.slice(4);
      if (to === "/dev/null") deleted.push(from);
      file = to.replace(/^b\//, "");
    } else if (line.startsWith("+") && file) {
      added.push({ file, line: line.slice(1) });
    }
  }
  return { deleted, added };
}

/**
 * The changed files that escalate a run, grouped by why. A change to
 * dependencies escalates too: the package manager's lockfile
 * (`pnpm-lock.yaml`), and each `package.json` for
 * which `dependenciesChanged` says its dependency fields changed; so does a
 * `package.json` whose `scripts` or `bin` changed (`scriptsChanged`), and one
 * whose `eslintConfig` or `jest` field changed (`configChanged`, as
 * `configFieldsChanged` says), with the lint, type or test configuration.
 * None is found when its function is not given. With `scope`, the paths in the
 * packet's Scope, a file outside all of them escalates too. With `weakened`,
 * as `weakenedTests` gives them, the suite's weakening escalates; with
 * `suppressed`, as `suppressedLint` gives them, so do lint suppressions.
 * `config`'s `escalate` rules apply along with the generic ones, which take
 * the lockfile and configuration files from `packageManager` (pnpm's entry
 * when none is given).
 * @param {string[]} files paths relative to the repository root
 * @param {{ dependenciesChanged?: (file: string) => boolean, scriptsChanged?: (file: string) => boolean, configChanged?: (file: string) => boolean, scope?: string[], weakened?: string[], suppressed?: string[], config?: StationConfig, packageManager?: PackageManager }} [options]
 * @returns {{ kind: string, files: string[] }[]}
 */
export function escalatingChanges(
  files,
  {
    dependenciesChanged = () => false,
    scriptsChanged = () => false,
    configChanged = () => false,
    scope,
    weakened = [],
    suppressed = [],
    config = DEFAULT_CONFIG,
    packageManager = PNPM,
  } = {},
) {
  const lockfile = lockfileRule(packageManager);
  const rules = escalationRules(config, packageManager).map((rule) => {
    if (rule.kind !== "lint, type or test configuration") return rule;
    const { test } = rule;
    return {
      kind: rule.kind,
      test: (/** @type {string} */ f) =>
        test(f) || (/(^|\/)package\.json$/.test(f) && configChanged(f)),
    };
  });
  rules.push(
    {
      kind: lockfile.kind,
      test: (/** @type {string} */ f) =>
        lockfile.test(f) || (/(^|\/)package\.json$/.test(f) && dependenciesChanged(f)),
    },
    {
      kind: "package scripts",
      test: (/** @type {string} */ f) => /(^|\/)package\.json$/.test(f) && scriptsChanged(f),
    },
    ...(scope
      ? [
          {
            kind: "files outside the packet's Scope",
            test: (/** @type {string} */ f) => !inScope(f, scope),
          },
        ]
      : []),
  );
  const groups = rules
    .map(({ kind, test }) => ({ kind, files: files.filter(test) }))
    .filter((group) => group.files.length > 0);
  if (weakened.length) groups.push({ kind: "the tests", files: weakened });
  if (suppressed.length) groups.push({ kind: "lint suppressions", files: suppressed });
  return groups;
}

/**
 * The path-scoped read rules for a headless session (claude --allowedTools):
 * its working directory, and each extra directory (an absolute path, such as
 * the issue's images directory). A bare "Read" would allow every path the
 * operator's account can read. Claude Code writes an absolute path in a rule
 * with a leading `//`.
 * @param {string[]} [extraDirs]
 */
export function readRules(extraDirs = []) {
  const patterns = ["./**", ...extraDirs.map((dir) => `/${dir.replace(/\/+$/, "")}/**`)];
  return patterns.flatMap((p) => [`Read(${p})`, `Glob(${p})`, `Grep(${p})`]);
}

/**
 * The operator's credentials outside the checkout, as paths under the home
 * directory: SSH and GPG keys, the gh, wrangler, npm, cloud and container
 * logins, git's stored credentials, and Claude Code's and Codex's own logins
 * and settings. Neither a headless session's commands nor the station's sandboxed checks
 * may read them.
 */
export const HOME_CREDENTIALS = [
  ".ssh",
  ".gnupg",
  ".config/gh",
  ".config/git/credentials",
  ".git-credentials",
  ".netrc",
  ".npmrc",
  ".wrangler",
  ".config/.wrangler",
  "Library/Preferences/.wrangler",
  ".aws",
  ".config/gcloud",
  ".azure",
  ".docker",
  ".kube",
  ".claude",
  ".claude.json",
  ".config/claude",
  ".codex",
];

/**
 * The local secrets in any checkout, as globs relative to the repository
 * root: its `.env` files, which the tracked `*.example` files are not.
 */
const LOCAL_SECRETS = ["**/.env", "**/.env.local", "**/.env.production"];

/**
 * The directory of the action log (lib/log.mjs), relative to the repository
 * root. No session or station check may read it.
 */
const ACTION_LOG_DIR = ".factory/log/";

/**
 * A repository-relative secret path or glob as a Read rule's pattern: a
 * directory (ending in `/`) with everything under it, a glob that matches at
 * any depth as it is, anything else from the checkout's root.
 * @param {string} p
 */
function readPattern(p) {
  if (p.endsWith("/")) return `./${p}**`;
  if (p.startsWith("**/")) return p;
  return `./${p}`;
}

/**
 * The files a headless session may never read (claude --disallowedTools): the
 * local secrets in the checkout (`LOCAL_SECRETS`, and the config's
 * `denyRead`, such as bobnet's `.dev.vars`, local certificate authority and
 * e2e harness state), the action log's directory (`ACTION_LOG_DIR`, with
 * SQLite's `-wal` and `-journal` files beside the database), and the
 * operator's credentials under the home directory (`HOME_CREDENTIALS`), which
 * a Read deny rule also keeps the session's sandboxed commands from.
 * @param {StationConfig} [config]
 */
export function readDenials(config = DEFAULT_CONFIG) {
  return [
    ...[...LOCAL_SECRETS, ...config.denyRead, ACTION_LOG_DIR].map((p) => `Read(${readPattern(p)})`),
    ...HOME_CREDENTIALS.map((p) => `Read(~/${p})`),
    ...HOME_CREDENTIALS.map((p) => `Read(~/${p}/**)`),
  ];
}

/** The read denials with no station config: the generic ones alone. */
export const READ_DENIALS = readDenials();

/**
 * The tools the factory session may use without asking (claude --allowedTools),
 * besides readRules(), with the package manager's commands from its entry
 * (pnpm's when none is given). Edit and Write reach only the worktree.
 * `pnpm exec` and `pnpm --filter` are allowed only for `vitest`, `tsc` and
 * the package scripts, so neither runs an arbitrary binary such as `git push`
 * or `gh`; the session lints through the `lint` script. `node` runs inside
 * the same session sandbox as every other command, so the session can answer
 * a one-off question with `node -e`. Like `node`, `python3` and `python` run
 * inside the same session sandbox, so the session can make a bulk edit with
 * one script. Python is not a zymase requirement and may be missing, so
 * nothing relies on it.
 * @param {PackageManager} [packageManager]
 */
export function sessionAllowedTools(packageManager = PNPM) {
  const { bin, run, exec, add, remove } = packageManager;
  const pm = (/** @type {string} */ words) => `Bash(${bin} ${words}:*)`;
  const ws = `${packageManager.workspaceFlags[0]} *`;
  return [
    "Edit(./**)",
    "Write(./**)",
    "TodoWrite",
    pm(run),
    pm(`${exec} vitest`),
    pm(`${exec} tsc`),
    pm(`${ws} ${run}`),
    pm(`${ws} test`),
    pm(`${ws} typecheck`),
    pm(`${ws} lint`),
    pm(`${ws} ${exec} vitest`),
    pm(`${ws} ${exec} tsc`),
    pm(`${ws} ${add}`),
    pm(`${ws} ${remove}`),
    pm(add),
    pm(packageManager.install[0]),
    pm(remove),
    pm("check-config"),
    "Bash(node:*)",
    "Bash(python3:*)",
    "Bash(python:*)",
    ...GIT_AND_LS_TOOLS,
  ];
}

/** The git and `ls` commands the factory session may use without asking. */
const GIT_AND_LS_TOOLS = [
  "Bash(git status:*)",
  "Bash(git diff:*)",
  "Bash(git log:*)",
  "Bash(git show:*)",
  "Bash(git add:*)",
  "Bash(git commit:*)",
  "Bash(git rm:*)",
  "Bash(git mv:*)",
  "Bash(ls:*)",
];

/**
 * The tools the factory session may never use (claude --disallowedTools),
 * besides READ_DENIALS: among them the package manager's one-off runners
 * (pnpm's `pnpm dlx` and `npx` when none is given).
 * @param {PackageManager} [packageManager]
 */
export function sessionDeniedTools(packageManager = PNPM) {
  return [
    "Bash(git push:*)",
    "Bash(gh:*)",
    ...packageManager.deniedRunners.map((r) => `Bash(${r}:*)`),
    // The Claude Code settings a resumed session in the worktree loads.
    "Edit(./.claude/**)",
    "Write(./.claude/**)",
    "WebFetch",
    "WebSearch",
  ];
}

/** The registry `pnpm add` and `pnpm install` fetch packages from. */
export const NPM_REGISTRY_HOST = "registry.npmjs.org";

/** The longest one station check (`checkCommand`) may run, in milliseconds: 30 minutes. */
export const CHECK_TIMEOUT_MS = 30 * 60 * 1000;

/** The longest one session turn (`runSession`) may run before the station stops it, in milliseconds: 2 hours. */
export const SESSION_TIMEOUT_MS = 2 * 60 * 60 * 1000;

/**
 * The settings every Claude Code session zymase starts runs with: the
 * operator's hooks (from ~/.claude/settings.json and the project's settings)
 * and the MCP servers a project settings file names are turned off, so a run
 * does not depend on what the operator has installed. The build session's
 * `sessionSettings()` and the draft and revise sessions'
 * `packetSessionSettings()` (lib/packet.mjs) both start from these.
 */
export const QUIET_SESSION_SETTINGS = Object.freeze({
  disableAllHooks: true,
  enableAllProjectMcpServers: false,
});

/**
 * The settings the station passes to its own session (claude --settings), as
 * JSON. They turn off hooks and every MCP server a settings file in the
 * worktree might name (`QUIET_SESSION_SETTINGS`, shared with the draft and
 * revise sessions' `packetSessionSettings()`); and they turn
 * the sandbox on for every Bash command, with no command exempt and no way for
 * the session to run one outside it; open it to the npm registry and to the
 * package manager's store and cache (its entry's `dirs`), so `pnpm add` and
 * `pnpm install` work; and let the session's test servers listen on local
 * ports. The sandbox part applies to the station's session only, not to
 * sessions started in the checkout.
 * @param {{ storeDir: string, cacheDir: string }} dirs
 */
export function sessionSettings({ storeDir, cacheDir }) {
  return JSON.stringify({
    ...QUIET_SESSION_SETTINGS,
    sandbox: {
      enabled: true,
      allowUnsandboxedCommands: false,
      excludedCommands: [],
      network: { allowedDomains: [NPM_REGISTRY_HOST], allowLocalBinding: true },
      filesystem: { allowWrite: [storeDir, cacheDir] },
    },
  });
}

/**
 * What no sandboxed command of the station's, nor any command of a Codex
 * session (lib/codex.mjs), may read, as absolute paths and globs: the operator's
 * credentials (`HOME_CREDENTIALS`), the main checkout's local secrets
 * (`LOCAL_SECRETS` and the config's `denyRead`), and its action log's
 * directory (`ACTION_LOG_DIR`).
 * @param {string} home
 * @param {string} repoRoot
 * @param {StationConfig} config
 */
export function sandboxReadDenials(home, repoRoot, config) {
  return [
    ...HOME_CREDENTIALS.map((p) => `${home}/${p}`),
    ...[...LOCAL_SECRETS, ...config.denyRead, ACTION_LOG_DIR].map(
      (p) => `${repoRoot}/${p.replace(/\/$/, "")}`,
    ),
  ];
}

/**
 * The sandbox the station runs its checks in (lib/sandbox.mjs, with
 * `srt` from @anthropic-ai/sandbox-runtime), as srt's settings JSON. A check
 * runs code the session wrote, so it gets nothing of the operator's: no
 * network but local ports, and no reads of the operator's credentials, the
 * main checkout's local secrets or its action log (`.factory/log/`). These settings let a command write only to
 * `scratch`, the run's sandbox directory (its `TMPDIR` and
 * `XDG_CONFIG_HOME`); each check widens that with `checkWriteRules()`. They
 * allow no macOS mach-service lookups (`network.allowMachLookup`): only the
 * screenshots command gets the config's `screenshots.allowMachLookup`, for
 * its own run (`checkCommand` in lib/sandbox.mjs).
 * @param {{ home: string, repoRoot: string, scratch: string, config?: StationConfig }} where
 */
export function checkSandboxSettings({ home, repoRoot, scratch, config = DEFAULT_CONFIG }) {
  return JSON.stringify({
    network: { allowedDomains: [], deniedDomains: [], allowLocalBinding: true },
    filesystem: {
      denyRead: sandboxReadDenials(home, repoRoot, config),
      allowRead: [],
      allowWrite: [scratch],
      denyWrite: [],
    },
  });
}

/**
 * The station's checks that only read the worktree: `lint` (`biome check`
 * without `--write`) and the operator steps' command (the config's
 * `operatorSteps`). A configured check marked `readOnly` joins them. Each may
 * write to the run's sandbox directory alone.
 */
export const READ_ONLY_CHECKS = ["lint", "operator-steps"];

/**
 * The paths one station check may write to, as srt's per-command filesystem
 * settings (`allowWrite`, `denyWrite`). A read-only check (`READ_ONLY_CHECKS`,
 * or one of `config`'s checks marked `readOnly`, such as bobnet's
 * `check-config`) may write to `scratch` alone. Any other check (typecheck, test, a packet's
 * command) also writes build output in the worktree, so it may write there
 * too, except to `.git` and `.claude`. The station fails a
 * check that leaves a tracked file changed, so what a test may leave behind
 * is ignored output such as `dist/`. Neither may write to pnpm's store or
 * cache, which only the install, before the session, writes to.
 * @param {{ name: string, worktree: string, scratch: string, config?: StationConfig }} check
 */
export function checkWriteRules({ name, worktree, scratch, config = DEFAULT_CONFIG }) {
  if (READ_ONLY_CHECKS.includes(name) || config.checks.some((c) => c.name === name && c.readOnly))
    return { allowWrite: [scratch], denyWrite: [] };
  return {
    allowWrite: [worktree, scratch],
    denyWrite: [`${worktree}/.git`, `${worktree}/.claude`],
  };
}

/**
 * @typedef {{ name: string, command: string, ok: boolean, tail: string }} Check
 * @typedef {{
 *   state: string,
 *   summary: string,
 *   reason?: string,
 *   reproduction?: { command?: string, before?: string, after?: string },
 *   validation?: string[],
 *   uncertainty?: string,
 *   question?: string,
 *   commitMessage?: string,
 * }} Claim  what the session said, in the shape of CLAIM_SCHEMA, or of
 *   CODEX_CLAIM_SCHEMA with its commitMessage
 */

/** The JSON Schema the session's final answer must match (claude --json-schema). */
export const CLAIM_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["state", "summary", "uncertainty"],
  properties: {
    state: { type: "string", enum: [...STATES] },
    summary: {
      type: "string",
      description: "What you did and found, in a few sentences, for the issue or the PR.",
    },
    reason: {
      type: "string",
      description:
        "For NO_OP, ESCALATE or RETRYABLE_FAILURE: the cause that stopped the run, in one sentence, such as the No-op rule that applies or the tool or host that failed. Omit for PR_READY.",
    },
    reproduction: {
      type: "object",
      additionalProperties: false,
      properties: {
        command: { type: "string", description: "The command that reproduces the problem." },
        before: { type: "string", description: "Its result before your change: the failure." },
        after: { type: "string", description: "Its result after your change." },
      },
    },
    validation: {
      type: "array",
      items: { type: "string" },
      description: "Each check you ran and its outcome, one per item.",
    },
    uncertainty: {
      type: "string",
      description: "What you are not sure of, or could not check. Say so plainly; never empty.",
    },
    question: {
      type: "string",
      description: "For ESCALATE: the decision a human has to make.",
    },
  },
};

/**
 * The JSON Schema a Codex session's final answer must match: CLAIM_SCHEMA and
 * the message the station commits the session's work with, since a Codex
 * session cannot commit (commitSessionWork() in lib/build.mjs).
 */
export const CODEX_CLAIM_SCHEMA = {
  ...CLAIM_SCHEMA,
  properties: {
    ...CLAIM_SCHEMA.properties,
    commitMessage: {
      type: "string",
      description:
        "For PR_READY, and for ESCALATE when you changed files: the message the station commits your work with. A subject line, a blank line, then the body.",
    },
  },
};

/**
 * The run's terminal state, decided from facts the session does not control.
 * Any escalating change makes the run ESCALATE, whatever the session claims
 * (or when it gives no valid claim), with the claim's reason or the failures
 * among its reasons: a human must see it either way. Otherwise the session's
 * claim stands when it gives up (NO_OP, ESCALATE, RETRYABLE_FAILURE), and a
 * PR_READY claim stands only when the branch has commits, no uncommitted
 * changes are left, and every check the station ran passed.
 * @param {{ claim: Claim | null, commits: number, checks: Check[], escalating: { kind: string, files: string[] }[], dirty: string[] }} facts
 * @returns {{ state: string, reasons: string[] }}
 */
export function decide({ claim, commits, checks, escalating, dirty }) {
  const valid = claim !== null && STATES.includes(/** @type {any} */ (claim.state));
  /** @type {string[]} */
  const reasons = [];
  if (!claim || !valid) reasons.push("the session ended without a valid final answer");
  else if (claim.state !== "PR_READY")
    reasons.push(
      claim.reason?.trim() || `the session stopped with ${claim.state} and gave no reason`,
    );
  else {
    if (commits === 0) reasons.push("the session claimed PR_READY but committed nothing");
    if (dirty.length) reasons.push(`uncommitted changes left behind: ${dirty.join(", ")}`);
    for (const c of checks.filter((c) => !c.ok)) reasons.push(`\`${c.command}\` failed`);
  }
  if (escalating.length)
    return {
      state: "ESCALATE",
      reasons: [
        ...escalating.map(({ kind, files }) => `changes ${kind}: ${files.join(", ")}`),
        ...reasons,
      ],
    };
  if (!claim || !valid) return { state: "RETRYABLE_FAILURE", reasons };
  if (claim.state !== "PR_READY") return { state: claim.state, reasons };
  if (reasons.length) return { state: "RETRYABLE_FAILURE", reasons };
  return {
    state: "PR_READY",
    reasons: ["commits present, every check passed, no escalating files"],
  };
}

/** A fenced block that the text inside cannot close. */
function fenced(text) {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = "`".repeat(longest + 1);
  return `${fence}\n${text.trim()}\n${fence}`;
}

/**
 * The run's evidence as Markdown: the PR description when the run opens a
 * PR, the issue comment otherwise. It opens with `Closes #<n>.` when it is a
 * PR description, as CLAUDE.md asks, and ends with the pending operator steps
 * (from the config's `operatorSteps` command) as a checklist for before the
 * merge; without any, that section is left out. When the station took
 * screenshots (`screenshots`, their file names), a Screenshots section after
 * the checks says it took them with the config's screenshots command and
 * that they are attached to the PR, and lists them; without any, that
 * section is left out. The line before the operator steps gives the session's
 * cost, or says that it is not reported when `runner` is `codex`.
 * @param {{
 *   issue: { number: number, title: string },
 *   state: string,
 *   reasons: string[],
 *   claim: Claim | null,
 *   checks: Check[],
 *   escalating: { kind: string, files: string[] }[],
 *   files: string[],
 *   commits: string[],
 *   base: string,
 *   cost: number,
 *   runner?: string,
 *   followedUp?: boolean,
 *   forPr: boolean,
 *   operatorSteps?: string[],
 *   skipped?: { command: string, why: string }[],
 *   screenshots?: string[],
 *   config?: StationConfig,
 * }} run
 */
export function evidence(run) {
  const { claim } = run;
  const out = [];
  if (run.forPr) out.push(`Closes #${run.issue.number}.`, "");
  out.push(`**Factory run: \`${run.state}\`**`, "");
  if (claim?.summary) out.push(claim.summary.trim(), "");
  if (run.state === "ESCALATE" && claim?.question)
    out.push("### Question", "", claim.question.trim(), "");
  out.push("### Why this state", "", ...run.reasons.map((r) => `- ${r}`), "");
  if (run.escalating.length) {
    out.push("### Needs a human look", "");
    for (const { kind, files } of run.escalating)
      out.push(`- ${kind}: ${files.map((f) => `\`${f}\``).join(", ")}`);
    out.push("");
  }
  const repro = claim?.reproduction;
  if (repro?.command || repro?.before || repro?.after) {
    out.push("### Reproduction (reported by the session)", "");
    if (repro.command) out.push(fenced(repro.command), "");
    if (repro.before) out.push("Before the change:", "", fenced(repro.before), "");
    if (repro.after) out.push("After the change:", "", fenced(repro.after), "");
  }
  if (run.checks.length) {
    out.push(`### Checks run by the station on \`${run.base}\`…HEAD`, "");
    for (const c of run.checks) out.push(`- ${c.ok ? "✅" : "❌"} \`${c.command}\``);
    out.push("");
    for (const c of run.checks.filter((c) => !c.ok))
      out.push(
        `<details><summary>\`${c.command}\` output (last lines)</summary>`,
        "",
        fenced(c.tail),
        "",
        "</details>",
        "",
      );
  }
  if (run.screenshots?.length) {
    const shots = run.config?.screenshots;
    out.push(
      "### Screenshots",
      "",
      `The station took these with ${shots ? `\`pnpm ${shots.args.join(" ")}\`` : "the config's screenshots command"} after the change. They are attached to the PR.`,
      "",
      ...run.screenshots.map((f) => `- \`${f}\``),
      "",
    );
  }
  if (run.skipped?.length) {
    out.push(
      "### Packet commands the station did not run",
      "",
      ...run.skipped.map((s) => `- \`${s.command}\`: ${s.why}`),
      "",
    );
  }
  if (claim?.validation?.length) {
    out.push(
      "### Other checks (reported by the session)",
      "",
      ...claim.validation.map((v) => `- ${v}`),
      "",
    );
  }
  if (run.commits.length) out.push("### Commits", "", ...run.commits.map((c) => `- ${c}`), "");
  if (run.files.length)
    out.push("### Files changed", "", ...run.files.map((f) => `- \`${f}\``), "");
  out.push("### Uncertainty", "", claim?.uncertainty?.trim() || "The session did not say.", "");
  if (run.followedUp)
    out.push(
      "The session answered while a background agent it started was still running; the station resumed it once after the agents finished and used its answer from that turn.",
      "",
    );
  const cost =
    run.runner === "codex"
      ? "codex session, cost not reported"
      : `session cost $${run.cost.toFixed(2)}`;
  out.push(`<sub>\`zymase build ${run.issue.number}\`, ${cost}</sub>`, "");
  const stepsCommand = run.config?.operatorSteps;
  if (run.operatorSteps?.length)
    out.push(
      "### Operator steps, before the merge",
      "",
      `${stepsCommand ? `\`${[stepsCommand.cmd, ...stepsCommand.args].join(" ")}\`` : "The operator steps command"} lists these as pending. They need the operator's sign-in, so the station leaves them to the operator.`,
      "",
      ...run.operatorSteps.map((s) => `- [ ] \`${s}\``),
    );
  return `${out.join("\n").trim()}\n`;
}

/**
 * The pending operator steps in the output of the config's `operatorSteps`
 * command, JSON with an `operatorSteps` array of strings (bobnet's
 * `check-config --json`); none when the output is not that JSON.
 * @param {string} stdout
 * @returns {string[]}
 */
export function operatorStepsFrom(stdout) {
  try {
    const steps = JSON.parse(stdout)?.operatorSteps;
    return Array.isArray(steps) ? steps.filter((s) => typeof s === "string") : [];
  } catch {
    return [];
  }
}

/**
 * The claim in a session's result event: its structured output when
 * --json-schema produced one, else the last JSON object in its final text.
 * Null when there is neither.
 * @param {any} result the stream-json `result` event
 * @returns {Claim | null}
 */
export function claimFrom(result) {
  if (result?.structured_output && typeof result.structured_output === "object")
    return result.structured_output;
  const text = typeof result?.result === "string" ? result.result : "";
  const blocks = [...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)\n```/g)].map((m) => m[1]);
  for (const candidate of [...blocks.reverse(), text]) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === "object" && typeof parsed.state === "string") return parsed;
    } catch {
      // not JSON; try the next candidate
    }
  }
  return null;
}

/** The most images the stations download from one issue. */
export const MAX_ISSUE_IMAGES = 10;

/**
 * @typedef {{ url: string, alt: string, source: string }} IssueImage
 * @typedef {{ author?: { login?: string } | null, createdAt?: string, body?: string | null }} IssueComment
 */

/**
 * Text with its fenced code blocks (``` or ~~~) left out.
 * @param {string} text
 */
function withoutFences(text) {
  const kept = [];
  /** @type {string | null} */
  let fence = null;
  for (const line of text.split("\n")) {
    const opener = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence === null) {
      if (opener) fence = opener[1];
      else kept.push(line);
    } else if (
      opener &&
      opener[1][0] === fence[0] &&
      opener[1].length >= fence.length &&
      !line.trim().slice(opener[1].length).trim()
    )
      fence = null;
  }
  return kept.join("\n");
}

/**
 * Whether a URL is an https image on GitHub's hosts:
 * github.com/user-attachments/… or *.githubusercontent.com.
 * @param {string} url
 */
function onGitHub(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:") return false;
    if (u.hostname === "github.com") return u.pathname.startsWith("/user-attachments/");
    return u.hostname.endsWith(".githubusercontent.com");
  } catch {
    return false;
  }
}

/**
 * The value of an HTML attribute in a tag, with `&amp;` decoded, or "".
 * @param {string} tag
 * @param {string} name
 */
function attribute(tag, name) {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  return (m?.[1] ?? m?.[2] ?? m?.[3] ?? "").replace(/&amp;/g, "&");
}

/**
 * The images in one piece of markdown, in order: `![alt](url)` and `<img src alt>`.
 * @param {string} text
 * @returns {{ url: string, alt: string }[]}
 */
function imagesIn(text) {
  const found = [];
  const pattern = /!\[([^\]]*)\]\(\s*<?([^\s)>]+)>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)|<img\b[^>]*>/gi;
  for (const m of withoutFences(text).matchAll(pattern)) {
    if (m[2] !== undefined) found.push({ url: m[2], alt: m[1].trim() });
    else found.push({ url: attribute(m[0], "src"), alt: attribute(m[0], "alt").trim() });
  }
  return found;
}

/**
 * The images in an issue that a station downloads for its session: the
 * body's, then each comment's in order (comments as `gh issue view --json
 * comments` gives them). Only https URLs on GitHub's hosts are kept, images
 * inside fenced code blocks and later copies of a URL are left out, and at
 * most MAX_ISSUE_IMAGES are listed, the first ones.
 * @param {string | null | undefined} body
 * @param {IssueComment[]} [comments]
 * @returns {IssueImage[]}
 */
export function issueImages(body, comments = []) {
  const pieces = [
    { text: body ?? "", source: "body" },
    ...comments.map((c) => ({
      text: c.body ?? "",
      source: `comment by ${c.author?.login ?? "someone"} at ${c.createdAt ?? "an unknown time"}`,
    })),
  ];
  /** @type {IssueImage[]} */
  const images = [];
  for (const { text, source } of pieces)
    for (const { url, alt } of imagesIn(text))
      if (onGitHub(url) && !images.some((i) => i.url === url)) images.push({ url, alt, source });
  return images.slice(0, MAX_ISSUE_IMAGES);
}

/** The image types the Read tool shows, by content type, with the extension a file gets. */
export const IMAGE_EXTENSIONS = new Map([
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/gif", "gif"],
  ["image/webp", "webp"],
]);

/**
 * The file name for the nth image downloaded, from the response's content
 * type (`image-1.png`, `image-2.jpg`, …), or null for a type the Read tool
 * does not show.
 * @param {number} n
 * @param {string | null | undefined} contentType
 * @returns {string | null}
 */
export function imageFileName(n, contentType) {
  const type = String(contentType ?? "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  const ext = IMAGE_EXTENSIONS.get(type);
  return ext ? `image-${n}.${ext}` : null;
}

/**
 * The note appended to a session's prompt that lists the issue's images: the
 * file each was saved as and where it came from, then those that could not be
 * fetched and why. "" when the issue holds no images.
 * @param {(IssueImage & { file?: string, skipped?: string })[]} images
 * @returns {string}
 */
export function imagesNote(images) {
  if (!images.length) return "";
  /** @param {IssueImage} i */
  const from = (i) =>
    `from ${i.source === "body" ? "the body" : `a ${i.source}`}${i.alt ? `; alt: ${i.alt}` : ""}`;
  const saved = images.filter((i) => i.file);
  const failed = images.filter((i) => !i.file);
  const files = saved.length === 1 ? "a file" : "files";
  const intro = !saved.length
    ? ""
    : saved.length === images.length
      ? ` ${saved.length === 1 ? "It is" : "They are"} saved as ${files} you can open with the Read tool:`
      : ` ${saved.length} of them ${saved.length === 1 ? "is" : "are"} saved as ${files} you can open with the Read tool:`;
  const lines = [
    `The issue holds ${images.length} image${images.length === 1 ? "" : "s"}.${intro}`,
    ...saved.map((i) => `- ${i.file} (${from(i)})`),
  ];
  if (failed.length)
    lines.push(
      "These could not be fetched:",
      ...failed.map((i) => `- ${i.url} (${from(i)}): ${i.skipped ?? "not fetched"}`),
    );
  return lines.join("\n");
}

/**
 * The note appended to a drafting session's prompt that lists a local idea's
 * images (`.factory/ideas/<key>.images/`, copied beside the draft): one line
 * per file. "" when the idea holds no images.
 * @param {string[]} files
 * @returns {string}
 */
export function localImagesNote(files) {
  if (!files.length) return "";
  const one = files.length === 1;
  return [
    `The idea holds ${files.length} image${one ? "" : "s"}. ${one ? "It is" : "They are"} saved as ${one ? "a file" : "files"} you can open with the Read tool:`,
    ...files.map((file) => `- ${file}`),
  ].join("\n");
}
