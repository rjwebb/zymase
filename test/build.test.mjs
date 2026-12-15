// @ts-check
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { build, localBundle, runCommand, TEST_RULE } from "../lib/build.mjs";
import { issueTemplate } from "../lib/factory.mjs";
import { TEMPLATE_PATH } from "../lib/init.mjs";
import { queryLog } from "../lib/log.mjs";

describe("the build session's test rule", () => {
  it("forbids loosening a test, and says updating an expectation is not loosening", () => {
    expect(TEST_RULE).toContain("Never loosen, skip or delete a test");
    expect(TEST_RULE).toContain("is not loosening it");
  });
});

describe("runCommand", () => {
  it("runs a command without blocking the event loop and resolves to its stdout", async () => {
    let fired = false;
    let firedFirst = false;
    setTimeout(() => {
      fired = true;
    }, 10);
    const running = runCommand("sh", ["-c", "sleep 1; echo ok"], process.cwd());
    expect(running).toBeInstanceOf(Promise);
    const stdout = await running.then((out) => {
      firedFirst = fired;
      return out;
    });
    expect(stdout).toBe("ok\n");
    expect(firedFirst).toBe(true);
  });
});

describe("localBundle", () => {
  const id = "1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d";
  /** @type {string} */
  let root;
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "zymase-local-bundle-"));
    mkdirSync(path.join(root, ".git"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("gives the bundle ID in the marker of the issue's draft", () => {
    const packets = path.join(root, ".factory", "packets");
    mkdirSync(packets, { recursive: true });
    writeFileSync(
      path.join(packets, "dead-links.md"),
      `<!-- factory-packet bundle=${id} issue=12 -->\n# Dead links show a raw code\n\n## What happens\n\nIt breaks.\n`,
    );
    expect(localBundle(root, 12)).toBe(id);
  });

  it("gives null for an issue with no draft and no bundle record", () => {
    expect(localBundle(root, 12)).toBeNull();
  });
});

describe("build's action log", () => {
  /** @type {string} */
  let root;
  const cwd = process.cwd();
  const PATH = process.env.PATH;
  beforeEach(() => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), "zymase-build-log-")));
    mkdirSync(path.join(root, ".git"));
    writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({
        name: "fixture",
        packageManager: "pnpm@10.0.0",
        scripts: { lint: "biome check", typecheck: "tsc", test: "vitest run" },
      }),
    );
    mkdirSync(path.join(root, path.dirname(TEMPLATE_PATH)), { recursive: true });
    writeFileSync(path.join(root, TEMPLATE_PATH), issueTemplate());
    // A gh that knows the repository and a closed issue #12, which the run ends as NO_OP.
    const bin = path.join(root, "bin");
    mkdirSync(bin);
    const issue = { number: 12, title: "Closed", body: "", state: "CLOSED", labels: [], url: "u" };
    writeFileSync(path.join(root, "issue.json"), JSON.stringify(issue));
    writeFileSync(
      path.join(bin, "gh"),
      `#!/bin/sh\ncase "$1 $2" in\n  "repo view") echo '{"nameWithOwner":"o/r"}' ;;\n  "issue view") cat '${path.join(root, "issue.json")}' ;;\n  *) exit 1 ;;\nesac\n`,
    );
    chmodSync(path.join(bin, "gh"), 0o755);
    process.env.PATH = `${bin}${path.delimiter}${PATH}`;
    process.chdir(root);
  });
  afterEach(() => {
    process.env.PATH = PATH;
    process.chdir(cwd);
    rmSync(root, { recursive: true, force: true });
  });

  it("records build-started and build-finished with the state and run directory", async () => {
    /** @type {import("../lib/io.mjs").Io} */
    const io = {
      out: () => {},
      err: () => {},
      ask: async () => [],
      confirm: async () => false,
      interactive: false,
      onEvent: () => {},
      job: "7",
    };
    const passing = {
      gh: async (/** @type {string[]} */ args) =>
        args[0] === "repo" ? JSON.stringify({ nameWithOwner: "o/r" }) : "",
      which: (/** @type {string} */ name) => `/usr/local/bin/${name}`,
      sandbox: async () => {},
    };
    expect(await build(12, { budget: "1", repairs: 0 }, io, passing)).toBe(0);
    const entries = queryLog(root, { issue: 12 });
    expect(entries.map((e) => [e.action, e.via, e.job])).toEqual([
      ["build-finished", "ui", "7"],
      ["build-started", "ui", "7"],
    ]);
    const runDir = entries[1].details?.runDir;
    expect(String(runDir)).toMatch(/^\.factory\/runs\/12-/);
    expect(entries[0].details).toEqual({ state: "NO_OP", runDir, exit: 0 });
    expect(entries[0].bundle).toBe(entries[1].bundle);
  });
});
