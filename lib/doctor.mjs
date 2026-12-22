// @ts-check
/**
 * `zymase doctor`: checks that a repository and this machine are ready for
 * the station before a `zymase build` run finds out partway through. Each
 * check gives its name, whether it passed, what is wrong and what to do.
 * The process calls (gh, the PATH lookup for claude or codex, the sandbox
 * start) go through `probes`, so tests can pass stand-ins; the file checks
 * read the real files.
 */
import { execFile } from "node:child_process";
import {
  accessSync,
  constants,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { SandboxManager } from "@anthropic-ai/sandbox-runtime";
import { MIN_CODEX_VERSION } from "./codex.mjs";
import {
  CONFIG_PATH,
  checkoutRoot,
  checkSandboxSettings,
  DEFAULT_CONFIG,
  loadConfig,
  REQUIRED_SECTIONS,
  SECTION_ORDER,
  templateSections,
} from "./factory.mjs";
import { TEMPLATE_PATH } from "./init.mjs";
import { detectPackageManager } from "./package-manager.mjs";
import { startSandbox } from "./sandbox.mjs";

/**
 * @typedef {{ name: string, ok: boolean, detail: string, fix: string }} DoctorCheck
 * @typedef {{
 *   gh: (args: string[], cwd: string) => Promise<string>,
 *   which: (name: string) => string | null,
 *   sandbox: (settings: string) => Promise<void>,
 * }} Probes
 *   `gh` runs gh (without blocking the event loop) and resolves with its
 *   stdout, rejecting when it exits non-zero;
 *   `which` finds an executable in PATH's directories without running it;
 *   `sandbox` starts srt's sandbox with the settings JSON and resets it.
 */

/** The root package.json scripts the station runs after every session. */
const STATION_SCRIPTS = ["lint", "typecheck", "test"];

/**
 * The path of the executable `name` in PATH's directories, or null.
 * @param {string} name
 * @param {string} [searchPath]
 * @returns {string | null}
 */
export function whichOnPath(name, searchPath = process.env.PATH ?? "") {
  for (const dir of searchPath.split(path.delimiter)) {
    if (!dir) continue;
    const file = path.join(dir, name);
    try {
      if (statSync(file).isFile()) {
        accessSync(file, constants.X_OK);
        return file;
      }
    } catch {
      // not here, or not executable
    }
  }
  return null;
}

/** @type {Probes} */
export const DEFAULT_PROBES = {
  gh: async (args, cwd) =>
    (await promisify(execFile)("gh", args, { cwd, encoding: "utf8" })).stdout,
  which: (name) => whichOnPath(name),
  sandbox: async (settings) => {
    try {
      await startSandbox(settings);
    } finally {
      await SandboxManager.reset();
    }
  },
};

/** @param {unknown} e */
const message = (e) => (e instanceof Error ? e.message : String(e)).trim();

/**
 * @param {string} name
 * @param {string} detail empty when the check passed
 * @param {string} fix
 * @returns {DoctorCheck}
 */
const check = (name, detail, fix) => ({ name, ok: !detail, detail, fix: detail ? fix : "" });

/**
 * What is wrong with an issue template's sections, against `SECTION_ORDER`
 * and `REQUIRED_SECTIONS`, or an empty string when nothing is.
 * @param {string} text
 */
function templateProblems(text) {
  const fields = templateSections(text);
  const labels = fields.map((f) => f.label);
  const problems = [];
  const missing = SECTION_ORDER.filter((s) => !labels.includes(s));
  if (missing.length) problems.push(`missing ${missing.join(", ")}`);
  const extra = labels.filter((l) => !SECTION_ORDER.includes(l));
  if (extra.length) problems.push(`extra ${extra.join(", ")}`);
  const known = labels.filter((l) => SECTION_ORDER.includes(l));
  const expected = SECTION_ORDER.filter((s) => labels.includes(s));
  if (known.join("\n") !== expected.join("\n"))
    problems.push(`out of order: ${known.join(", ")} (expected ${expected.join(", ")})`);
  const flags = fields.filter(
    (f) => SECTION_ORDER.includes(f.label) && f.required !== REQUIRED_SECTIONS.includes(f.label),
  );
  for (const f of flags)
    problems.push(
      `${f.label} is ${f.required ? "required" : "optional"} but should be ${f.required ? "optional" : "required"}`,
    );
  return problems.join("; ");
}

/**
 * The checks for the checkout at `repoRoot`, in order: package.json scripts,
 * package manager, station config, issue template, gh, the runner and the
 * sandbox. The sixth looks on PATH for the program that runs a build's
 * session, without running it, and is named after it: `claude`, or `codex`
 * when `runner` is `codex`, which then needs no `claude`. Codex's version is
 * checked when a session starts (runCodexSession() in lib/codex.mjs).
 * @param {string} repoRoot
 * @param {Partial<Probes>} [probes]
 * @param {string} [runner]
 * @returns {Promise<DoctorCheck[]>}
 */
export async function doctorChecks(repoRoot, probes = {}, runner = "claude") {
  const { gh, which, sandbox } = { ...DEFAULT_PROBES, ...probes };
  /** @type {DoctorCheck[]} */
  const checks = [];

  // 1. The scripts the station runs.
  let scriptsDetail = "";
  try {
    const pkg = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8"));
    const scripts = pkg?.scripts ?? {};
    const missing = STATION_SCRIPTS.filter((s) => typeof scripts[s] !== "string");
    if (missing.length) scriptsDetail = `package.json has no ${missing.join(", ")} script`;
  } catch (e) {
    scriptsDetail = `cannot read package.json: ${message(e)}`;
  }
  checks.push(
    check(
      "package.json scripts",
      scriptsDetail,
      `add ${STATION_SCRIPTS.join(", ")} scripts to the root package.json; the station runs each after the session`,
    ),
  );

  // 2. The package manager.
  const detected = detectPackageManager(repoRoot);
  checks.push(
    check(
      "package manager",
      detected.manager ? "" : (detected.error ?? "unknown"),
      "set package.json's packageManager field (pnpm@<version>) or commit pnpm-lock.yaml",
    ),
  );

  // 3. The station config.
  let config = DEFAULT_CONFIG;
  let configDetail = "";
  try {
    config = loadConfig(repoRoot);
  } catch (e) {
    configDetail = message(e);
  }
  checks.push(
    check(
      "station config",
      configDetail,
      `fix ${CONFIG_PATH} (see the comments on DEFAULT_CONFIG in lib/factory.mjs), or remove it to use the defaults`,
    ),
  );

  // 4. The issue template.
  const templateFile = path.join(repoRoot, TEMPLATE_PATH);
  const templateExists = existsSync(templateFile);
  checks.push(
    check(
      "issue template",
      templateExists
        ? templateProblems(readFileSync(templateFile, "utf8"))
        : `${TEMPLATE_PATH} is missing`,
      templateExists
        ? `run zymase init --force to rewrite ${TEMPLATE_PATH}`
        : `run zymase init to write ${TEMPLATE_PATH}`,
    ),
  );

  // 5. gh.
  let ghDetail = "";
  try {
    await gh(["auth", "status"], repoRoot);
    try {
      const repo = JSON.parse(
        await gh(["repo", "view", "--json", "nameWithOwner"], repoRoot),
      )?.nameWithOwner;
      if (typeof repo !== "string" || !repo) ghDetail = "gh repo view names no repository";
    } catch (e) {
      ghDetail = `gh repo view failed: ${message(e)}`;
    }
  } catch (e) {
    ghDetail = `gh auth status failed: ${message(e)}`;
  }
  checks.push(
    check("gh", ghDetail, "install gh, run gh auth login, and give the checkout a GitHub remote"),
  );

  // 6. The runner: claude or codex.
  checks.push(
    runner === "codex"
      ? check(
          "codex",
          which("codex") ? "" : "codex is not on PATH",
          `install Codex ${MIN_CODEX_VERSION} or later, so codex is on PATH, and run codex login`,
        )
      : check(
          "claude",
          which("claude") ? "" : "claude is not on PATH",
          "install Claude Code and sign in, so claude is on PATH",
        ),
  );

  // 7. The sandbox the checks run in.
  // Its scratch directory is outside the checkout, as build's is.
  let sandboxDetail = "";
  let scratch = "";
  try {
    scratch = realpathSync(mkdtempSync(path.join(os.tmpdir(), "zymase-doctor-")));
    await sandbox(checkSandboxSettings({ home: os.homedir(), repoRoot, scratch, config }));
  } catch (e) {
    sandboxDetail = message(e);
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
  checks.push(
    check(
      "sandbox",
      sandboxDetail,
      'srt needs macOS, or Linux with bubblewrap, socat and ripgrep installed (README "Requirements")',
    ),
  );

  return checks;
}

/**
 * Runs `zymase doctor` in the checkout holding the working directory,
 * printing one line per check, and returns the exit code: 1 outside a
 * checkout or when a check fails, else 0.
 * @param {Partial<Probes>} [probes]
 * @param {string} [runner] what builds run their session with, as doctorChecks() takes it
 * @returns {Promise<number>}
 */
export async function doctorCommand(probes = {}, runner = "claude") {
  const repoRoot = checkoutRoot(process.cwd());
  if (!repoRoot) {
    console.log("✗ git checkout: not in a git checkout; run zymase doctor from the repository");
    return 1;
  }
  const checks = await doctorChecks(repoRoot, probes, runner);
  for (const c of checks) {
    if (c.ok) console.log(`✓ ${c.name}`);
    else console.log(`✗ ${c.name}: ${c.detail}\n  ${c.fix}`);
  }
  return checks.every((c) => c.ok) ? 0 : 1;
}
