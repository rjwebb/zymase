// @ts-check
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  detectPackageManager,
  detectPackageManagerFrom,
  PACKAGE_MANAGERS,
} from "../lib/package-manager.mjs";

const field = (/** @type {string} */ pm) => JSON.stringify({ name: "x", packageManager: pm });
const pnpm = PACKAGE_MANAGERS.pnpm;

describe("detectPackageManagerFrom", () => {
  it("takes the packageManager field alone", () => {
    expect(detectPackageManagerFrom(field("pnpm@10.16.1"), [])).toEqual({ manager: pnpm });
    const yarn = detectPackageManagerFrom(field("yarn@4.1.0"), []);
    expect(yarn.manager).toBeUndefined();
    expect(yarn.error).toContain("yarn (from packageManager yarn@4.1.0)");
  });

  it("takes a single lockfile alone", () => {
    expect(detectPackageManagerFrom(null, ["pnpm-lock.yaml"])).toEqual({ manager: pnpm });
    expect(detectPackageManagerFrom("{}", ["pnpm-lock.yaml"])).toEqual({ manager: pnpm });
    expect(detectPackageManagerFrom(null, ["package-lock.json"]).error).toContain(
      "npm (package-lock.json)",
    );
    expect(detectPackageManagerFrom(null, ["yarn.lock"]).error).toContain("yarn (yarn.lock)");
  });

  it("takes the field with its own lockfile", () => {
    expect(detectPackageManagerFrom(field("pnpm@10.16.1"), ["pnpm-lock.yaml"])).toEqual({
      manager: pnpm,
    });
  });

  it("refuses a field and a lockfile that disagree", () => {
    const r = detectPackageManagerFrom(field("npm@10.9.0"), ["pnpm-lock.yaml"]);
    expect(r.manager).toBeUndefined();
    expect(r.error).toContain("packageManager npm@10.9.0 but pnpm-lock.yaml");
  });

  it("refuses more than one lockfile", () => {
    const r = detectPackageManagerFrom(field("pnpm@10.16.1"), ["pnpm-lock.yaml", "yarn.lock"]);
    expect(r.manager).toBeUndefined();
    expect(r.error).toContain("pnpm-lock.yaml");
    expect(r.error).toContain("yarn.lock");
  });

  it("refuses no field and no lockfile", () => {
    expect(detectPackageManagerFrom(null, []).error).toContain(
      "no packageManager field and no lockfile",
    );
    expect(detectPackageManagerFrom("{}", []).error).toContain(
      "no packageManager field and no lockfile",
    );
  });
});

describe("detectPackageManager", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "package-manager-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("reads the root package.json and the lockfiles in a directory", () => {
    const repo = path.join(dir, "a");
    mkdirSync(repo);
    writeFileSync(path.join(repo, "package.json"), field("pnpm@10.16.1"));
    writeFileSync(path.join(repo, "pnpm-lock.yaml"), "");
    expect(detectPackageManager(repo)).toEqual({ manager: pnpm });
    writeFileSync(path.join(repo, "yarn.lock"), "");
    expect(detectPackageManager(repo).error).toContain("yarn.lock");
  });

  it("detects pnpm in this repository", () => {
    const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
    expect(detectPackageManager(root)).toEqual({ manager: pnpm });
  });
});

describe("the pnpm entry", () => {
  it("holds pnpm's commands and files", () => {
    expect(pnpm.bin).toBe("pnpm");
    expect(pnpm.install).toEqual(["install", "--frozen-lockfile", "--prefer-offline"]);
    expect(pnpm.lockfile).toBe("pnpm-lock.yaml");
    expect(pnpm.configFiles).toEqual(["pnpm-workspace.yaml", ".npmrc"]);
    expect(pnpm.dependencyField).toBe("pnpm");
    expect(pnpm.workspaceFlags).toEqual(["--filter", "-F"]);
    expect([pnpm.run, pnpm.exec, pnpm.add, pnpm.addRoot, pnpm.remove]).toEqual([
      "run",
      "exec",
      "add",
      "add -w",
      "remove",
    ]);
    expect(pnpm.deniedRunners).toEqual(["pnpm dlx", "npx"]);
  });

  it("finds its store above the versioned directory and its configured cache", async () => {
    /** @type {string[][]} */
    const calls = [];
    const run = async (/** @type {string} */ cmd, /** @type {string[]} */ args) => {
      calls.push([cmd, ...args]);
      return args[0] === "store" ? "/h/Library/pnpm/store/v10\n" : "/c\n";
    };
    expect(await pnpm.dirs(run, { platform: "darwin", home: "/h", env: {} })).toEqual({
      storeDir: "/h/Library/pnpm/store",
      cacheDir: "/c",
    });
    expect(calls).toEqual([
      ["pnpm", "store", "path"],
      ["pnpm", "config", "get", "cache-dir"],
    ]);
    const unset = async (/** @type {string} */ _cmd, /** @type {string[]} */ args) =>
      args[0] === "store" ? "/s/v10\n" : "undefined\n";
    expect(await pnpm.dirs(unset, { platform: "darwin", home: "/h", env: {} })).toEqual({
      storeDir: "/s",
      cacheDir: "/h/Library/Caches/pnpm",
    });
  });
});
