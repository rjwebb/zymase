// @ts-check
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("the zymase command", () => {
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
    const r = spawnSync(process.execPath, [script, ...args], {
      encoding: "utf8",
      env: { PATH: "" },
      timeout: 10_000,
    });
    expect(watched.map(listing)).toEqual(before);
    return r;
  };

  it.each([["--help"], ["-h"]])("lists every subcommand for %s", (flag) => {
    const r = cli(flag);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Usage: zymase");
    for (const sub of ["draft", "revise", "check", "post", "build"])
      expect(r.stdout).toMatch(new RegExp(`^ +${sub}\\b.*\\S {2,}\\S`, "m"));
  });

  it.each([[[]], [["factory", "12"]], [["packet", "draft", "12"]]])(
    "rejects %j with exit 2 and the usage hint on stderr",
    (args) => {
      const r = cli(...args);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("(run with --help for usage)");
      expect(r.stdout).toBe("");
    },
  );

  it("lists build's options", () => {
    const r = cli("build", "--help");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Usage: zymase build");
    for (const o of ["--post", "--dry-run", "--force", "--budget", "--repairs"])
      expect(r.stdout).toContain(o);
  });

  it("lists the ui subcommand", () => {
    const r = cli("--help");
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^ +ui\b.*\S {2,}\S/m);
  });

  it("lists the idea subcommand", () => {
    const r = cli("--help");
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^ +idea\b.*\S {2,}\S/m);
  });

  it("lists idea's options", () => {
    const r = cli("idea", "--help");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Usage: zymase idea");
    expect(r.stdout).toContain("--force");
  });

  it("lists ui's options", () => {
    const r = cli("ui", "--help");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Usage: zymase ui");
    expect(r.stdout).toContain("--port");
  });

  it("rejects a ui port that is not a number with exit 2", () => {
    const r = cli("ui", "--port", "lots");
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("(run with --help for usage)");
  });

  it("is the package's only binary", () => {
    const pkg = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8"));
    expect(pkg.bin).toEqual({ zymase: "bin/zymase.mjs" });
  });
});
