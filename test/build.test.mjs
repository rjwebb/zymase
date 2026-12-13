// @ts-check
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { build, localBundle } from "../lib/build.mjs";
import { issueTemplate } from "../lib/factory.mjs";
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

describe("build's action log entries", () => {
  /** @type {string} */
  let dir;
  const cwd = process.cwd();
  const PATH = process.env.PATH;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "zymase-build-log-"));
  });
  afterEach(() => {
    process.chdir(cwd);
    process.env.PATH = PATH;
    rmSync(dir, { recursive: true, force: true });
  });

  it("records build-started, then build-finished with the terminal state and run directory", async () => {
    const root = path.join(dir, "repo");
    const bin = path.join(dir, "bin");
    mkdirSync(path.join(root, ".git"), { recursive: true });
    mkdirSync(path.join(root, ".github", "ISSUE_TEMPLATE"), { recursive: true });
    mkdirSync(bin);
    writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({
        packageManager: "pnpm@10.0.0",
        scripts: { lint: "true", typecheck: "true", test: "true" },
      }),
    );
    writeFileSync(path.join(root, ".github", "ISSUE_TEMPLATE", "factory.yml"), issueTemplate());
    const issue = { number: 12, title: "x", state: "CLOSED", labels: [], body: "", comments: [] };
    writeFileSync(path.join(dir, "issue.json"), JSON.stringify(issue));
    writeFileSync(
      path.join(bin, "gh"),
      [
        "#!/bin/sh",
        `if [ "$1" = repo ]; then echo '{"nameWithOwner":"o/r"}'; exit 0; fi`,
        `if [ "$1" = issue ] && [ "$2" = view ]; then cat "${path.join(dir, "issue.json")}"; exit 0; fi`,
        "exit 1",
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    process.env.PATH = `${bin}:${PATH}`;
    process.chdir(root);
    /** @type {string[]} */
    const lines = [];
    /** @type {import("../lib/io.mjs").Io} */
    const io = {
      out: (text) => lines.push(text),
      err: (text) => lines.push(text),
      ask: async () => [],
      confirm: async () => false,
      interactive: false,
      onEvent: () => {},
    };
    const code = await build(12, { budget: "5", repairs: 1 }, io, {
      gh: () => '{"nameWithOwner":"o/r"}',
      which: () => "/bin/claude",
      sandbox: async () => {},
    });
    expect(code, lines.join("\n")).toBe(0);
    const entries = queryLog(realpathSync(root), { issue: 12 });
    expect(entries.map((e) => e.action)).toEqual(["build-finished", "build-started"]);
    const [finished, started] = entries;
    expect(started).toMatchObject({ via: "cli", job: null });
    expect(String(started.details?.runDir)).toMatch(/^\.factory\/runs\/12-/);
    expect(finished).toMatchObject({
      via: "cli",
      details: { exit: 0, state: "NO_OP", runDir: started.details?.runDir, pr: null },
    });
  });
});
