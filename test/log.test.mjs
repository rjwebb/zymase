import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { LOG_PATH, queryLog, recordAction } from "../lib/log.mjs";

function tmpRepo() {
  return mkdtempSync(path.join(os.tmpdir(), "zymase-log-"));
}

describe("recordAction", () => {
  it("makes .factory/log/ and inserts a row stamped with the time", () => {
    const repo = tmpRepo();
    expect(existsSync(path.join(repo, ".factory/log"))).toBe(false);
    recordAction(repo, { action: "idea", via: "cli", bundle: "b1", details: { file: "x.md" } });
    expect(existsSync(path.join(repo, LOG_PATH))).toBe(true);
    const [entry] = queryLog(repo, {});
    expect(entry).toMatchObject({
      action: "idea",
      via: "cli",
      bundle: "b1",
      issue: null,
      job: null,
      details: { file: "x.md" },
      source: null,
    });
    expect(new Date(entry.time).toISOString()).toBe(entry.time);
  });

  it("warns and does not throw when the directory cannot be written", () => {
    const repo = tmpRepo();
    mkdirSync(path.join(repo, ".factory"));
    chmodSync(path.join(repo, ".factory"), 0o500);
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(() => recordAction(repo, { action: "idea" })).not.toThrow();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toMatch(/action log/);
    } finally {
      warn.mockRestore();
      chmodSync(path.join(repo, ".factory"), 0o700);
    }
  });
});

describe("loading node:sqlite", () => {
  it("keeps SQLite's ExperimentalWarning out of stderr and lets other warnings through", () => {
    const repo = tmpRepo();
    const logUrl = pathToFileURL(path.resolve("lib/log.mjs")).href;
    const script = `
      const { recordAction, queryLog } = await import(${JSON.stringify(logUrl)});
      recordAction(${JSON.stringify(repo)}, { action: "x" });
      queryLog(${JSON.stringify(repo)}, {});
      process.emitWarning("another experiment", "ExperimentalWarning");
    `;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      encoding: "utf8",
    });
    expect(run.status).toBe(0);
    expect(run.stderr).not.toMatch(/SQLite/);
    expect(run.stderr).toMatch(/ExperimentalWarning: another experiment/);
  });
});

describe("queryLog", () => {
  it("returns entries newest first and applies each filter and limit", async () => {
    const repo = tmpRepo();
    recordAction(repo, { action: "draft-started", bundle: "a", issue: 1 });
    await new Promise((r) => setTimeout(r, 5));
    recordAction(repo, { action: "draft-finished", bundle: "a", issue: 1, details: { exit: 0 } });
    await new Promise((r) => setTimeout(r, 5));
    recordAction(repo, { action: "post", bundle: "b", issue: 2 });
    const all = queryLog(repo, {});
    expect(all.map((e) => e.action)).toEqual(["post", "draft-finished", "draft-started"]);
    expect(queryLog(repo, { bundle: "a" }).map((e) => e.action)).toEqual([
      "draft-finished",
      "draft-started",
    ]);
    expect(queryLog(repo, { issue: 2 }).map((e) => e.action)).toEqual(["post"]);
    expect(queryLog(repo, { action: "draft-started" })).toHaveLength(1);
    expect(queryLog(repo, { since: all[1].time }).map((e) => e.action)).toEqual([
      "post",
      "draft-finished",
    ]);
    expect(queryLog(repo, { until: all[1].time }).map((e) => e.action)).toEqual([
      "draft-finished",
      "draft-started",
    ]);
    expect(queryLog(repo, { limit: 1 }).map((e) => e.action)).toEqual(["post"]);
    expect(all[1].details).toEqual({ exit: 0 });
  });

  it("gives [] and creates no file when there is no database", () => {
    const repo = tmpRepo();
    expect(queryLog(repo, {})).toEqual([]);
    expect(existsSync(path.join(repo, ".factory"))).toBe(false);
  });
});
