// @ts-check
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LOG_PATH, queryLog, recordAction } from "../lib/log.mjs";

describe("the action log", () => {
  /** @type {string} */
  let root;
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "zymase-log-"));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  });

  it("records an action with its time, making .factory/log/ when it is missing", () => {
    expect(existsSync(path.join(root, ".factory/log"))).toBe(false);
    const before = new Date().toISOString();
    recordAction(root, { action: "idea", via: "cli", bundle: "b1", details: { file: "x.md" } });
    expect(existsSync(path.join(root, LOG_PATH))).toBe(true);
    const [entry] = queryLog(root);
    expect(entry).toMatchObject({
      action: "idea",
      via: "cli",
      bundle: "b1",
      issue: null,
      job: null,
      details: { file: "x.md" },
      source: null,
    });
    expect(entry.time >= before).toBe(true);
    expect(Number.isNaN(Date.parse(entry.time))).toBe(false);
  });

  it("returns entries newest first, and applies each filter and the limit", () => {
    recordAction(root, { time: "2026-01-01T00:00:00.000Z", action: "idea", bundle: "a" });
    recordAction(root, { time: "2026-01-02T00:00:00.000Z", action: "post", bundle: "a", issue: 5 });
    recordAction(root, { time: "2026-01-03T00:00:00.000Z", action: "build-started", issue: 5 });
    recordAction(root, { time: "2026-01-04T00:00:00.000Z", action: "build-started", issue: 6 });
    const times = (/** @type {{ time: string }[]} */ es) => es.map((e) => e.time.slice(0, 10));
    expect(times(queryLog(root))).toEqual(["2026-01-04", "2026-01-03", "2026-01-02", "2026-01-01"]);
    expect(times(queryLog(root, { bundle: "a" }))).toEqual(["2026-01-02", "2026-01-01"]);
    expect(times(queryLog(root, { issue: 5 }))).toEqual(["2026-01-03", "2026-01-02"]);
    expect(times(queryLog(root, { action: "build-started" }))).toEqual([
      "2026-01-04",
      "2026-01-03",
    ]);
    expect(times(queryLog(root, { since: "2026-01-02T00:00:00.000Z" }))).toEqual([
      "2026-01-04",
      "2026-01-03",
      "2026-01-02",
    ]);
    expect(times(queryLog(root, { until: "2026-01-03T00:00:00.000Z" }))).toEqual([
      "2026-01-02",
      "2026-01-01",
    ]);
    expect(times(queryLog(root, { limit: 2 }))).toEqual(["2026-01-04", "2026-01-03"]);
  });

  it("imports past work once, when it first makes the log", () => {
    const id = "44444444-4444-4444-8444-444444444444";
    mkdirSync(path.join(root, ".factory/bundles"), { recursive: true });
    writeFileSync(
      path.join(root, `.factory/bundles/${id}.json`),
      JSON.stringify({ id, created: "2026-01-01T00:00:00.000Z", idea: { issue: 3 } }),
    );
    recordAction(root, { action: "idea", via: "cli" });
    recordAction(root, { action: "post", via: "cli" });
    const imported = queryLog(root, { action: "bundle-created" });
    expect(imported).toHaveLength(1);
    expect(imported[0]).toMatchObject({
      time: "2026-01-01T00:00:00.000Z",
      via: "import",
      bundle: id,
      source: `bundle:${id}:created`,
    });
    expect(queryLog(root).map((e) => e.action)).toEqual(["post", "idea", "bundle-created"]);
  });

  it("gives no entries for a checkout with no log, and creates none", () => {
    expect(queryLog(root)).toEqual([]);
    expect(existsSync(path.join(root, ".factory"))).toBe(false);
  });

  it("warns and goes on when the log cannot be written", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    mkdirSync(path.join(root, ".factory"));
    chmodSync(path.join(root, ".factory"), 0o500);
    try {
      expect(() => recordAction(root, { action: "idea" })).not.toThrow();
    } finally {
      chmodSync(path.join(root, ".factory"), 0o700);
    }
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toMatch(/action log/);
  });
});
