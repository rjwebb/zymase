// @ts-check
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { build, localBundle } from "../lib/build.mjs";
import { createBundle } from "../lib/bundle.mjs";
import { issueTemplate } from "../lib/factory.mjs";
import { TEMPLATE_PATH } from "../lib/init.mjs";
import { queryLog } from "../lib/log.mjs";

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
  let dir;
  const cwd = process.cwd();
  const PATH = process.env.PATH;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "zymase-build-log-"));
  });
  afterEach(() => {
    process.env.PATH = PATH;
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  });

  it("records build-started with the run directory, and build-finished however the run ends", async () => {
    const root = path.join(dir, "repo");
    const bin = path.join(dir, "bin");
    mkdirSync(path.join(root, ".git"), { recursive: true });
    mkdirSync(bin);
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
    const bundle = createBundle(root, { idea: { issue: 12 } }).id;
    const issue = JSON.stringify({
      number: 12,
      title: "Dead links",
      body: "",
      state: "OPEN",
      labels: [],
      url: "https://github.com/o/r/issues/12",
      comments: [],
    });
    writeFileSync(path.join(dir, "issue.json"), issue);
    // gh answers `repo view` and `issue view`; anything else, git included, fails.
    writeFileSync(
      path.join(bin, "gh"),
      `#!/bin/sh
case "$1 $2" in
  "repo view") echo '{"nameWithOwner":"o/r"}' ;;
  "issue view") cat '${path.join(dir, "issue.json")}' ;;
  *) exit 1 ;;
esac
`,
    );
    chmodSync(path.join(bin, "gh"), 0o755);
    process.env.PATH = `${bin}${path.delimiter}${PATH}`;
    process.chdir(root);

    const io = {
      out: () => {},
      err: () => {},
      ask: async () => [],
      confirm: async () => false,
      interactive: false,
      onEvent: () => {},
    };
    const probes = {
      gh: (/** @type {string[]} */ args) =>
        args[0] === "repo" ? JSON.stringify({ nameWithOwner: "o/r" }) : "",
      which: (/** @type {string} */ name) => `/usr/local/bin/${name}`,
      sandbox: async () => {},
    };
    await build(12, { budget: "5", repairs: 1 }, io, probes).catch(() => null);

    const entries = queryLog(root, { issue: 12 });
    const actions = entries.map((e) => e.action);
    expect(actions).toEqual(["build-finished", "build-started"]);
    const [finished, started] = entries;
    expect(started.via).toBe("cli");
    expect(started.details.runDir).toMatch(/^\.factory\/runs\/12-/);
    // The issue's body is no packet, so the run escalates before any worktree.
    expect(finished.details).toEqual({
      state: "ESCALATE",
      exitCode: 0,
      runDir: started.details.runDir,
      prUrl: null,
    });
    expect(started.bundle).toBe(bundle);
    expect(finished.bundle).toBe(bundle);
  });
});
