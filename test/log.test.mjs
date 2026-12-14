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

  it("gives no entries for a checkout with no log, and creates none", () => {
    expect(queryLog(root)).toEqual([]);
    expect(existsSync(path.join(root, ".factory"))).toBe(false);
  });

  it("imports past work once when it creates the log, leaving out what is dated after the process started", () => {
    const old = "1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d";
    const fresh = "2b3c4d5e-6f7a-4b2c-9d3e-4f5a6b7c8d9e";
    mkdirSync(path.join(root, ".factory/bundles"), { recursive: true });
    const record = (/** @type {string} */ id, /** @type {string} */ created) =>
      writeFileSync(
        path.join(root, `.factory/bundles/${id}.json`),
        JSON.stringify({ id, created, idea: { issue: 7 }, archived: null }),
      );
    record(old, "2026-01-01T09:00:00.000Z");
    record(fresh, new Date().toISOString());

    recordAction(root, { action: "idea", via: "cli", bundle: fresh });
    recordAction(root, { action: "post", via: "cli", bundle: old });

    expect(queryLog(root).map((e) => [e.action, e.via, e.bundle, e.source])).toEqual([
      ["post", "cli", old, null],
      ["idea", "cli", fresh, null],
      ["bundle-created", "import", old, `bundle:${old}:created`],
    ]);
    expect(queryLog(root, { action: "bundle-created" })[0]).toMatchObject({
      time: "2026-01-01T09:00:00.000Z",
      details: { idea: { issue: 7 } },
    });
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
