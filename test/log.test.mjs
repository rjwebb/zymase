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
    chmodSync(root, 0o755);
    if (existsSync(path.join(root, ".factory"))) chmodSync(path.join(root, ".factory"), 0o755);
    rmSync(root, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it("records an action with its time, making .factory/log/ when it is missing", () => {
    expect(existsSync(path.join(root, ".factory/log"))).toBe(false);
    const before = new Date().toISOString();
    recordAction(root, { action: "idea", via: "cli", bundle: "b1", details: { file: "x.md" } });
    expect(existsSync(path.join(root, LOG_PATH))).toBe(true);
    const [entry, ...rest] = queryLog(root);
    expect(rest).toEqual([]);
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
    expect(new Date(entry.time).toISOString()).toBe(entry.time);
  });

  it("queries newest first, with each filter and a limit", () => {
    recordAction(root, { action: "idea", bundle: "a", time: "2026-01-01T00:00:00.000Z" });
    recordAction(root, {
      action: "draft-started",
      bundle: "a",
      issue: 5,
      time: "2026-01-02T00:00:00.000Z",
    });
    recordAction(root, {
      action: "build-started",
      bundle: "b",
      issue: 7,
      job: "j1",
      via: "ui",
      time: "2026-01-03T00:00:00.000Z",
    });
    const actions = (/** @type {any[]} */ rows) => rows.map((r) => r.action);
    expect(actions(queryLog(root))).toEqual(["build-started", "draft-started", "idea"]);
    expect(actions(queryLog(root, { bundle: "a" }))).toEqual(["draft-started", "idea"]);
    expect(actions(queryLog(root, { issue: 7 }))).toEqual(["build-started"]);
    expect(actions(queryLog(root, { action: "idea" }))).toEqual(["idea"]);
    expect(actions(queryLog(root, { since: "2026-01-02T00:00:00.000Z" }))).toEqual([
      "build-started",
      "draft-started",
    ]);
    expect(actions(queryLog(root, { until: "2026-01-02T00:00:00.000Z" }))).toEqual([
      "draft-started",
      "idea",
    ]);
    expect(actions(queryLog(root, { limit: 1 }))).toEqual(["build-started"]);
    expect(queryLog(root, { action: "build-started" })[0]).toMatchObject({
      via: "ui",
      job: "j1",
      issue: 7,
      details: {},
    });
  });

  it("gives no entries and creates no file when there is no log", () => {
    expect(queryLog(root)).toEqual([]);
    expect(existsSync(path.join(root, ".factory"))).toBe(false);
  });

  it("warns and goes on when the log cannot be written", () => {
    mkdirSync(path.join(root, ".factory"));
    writeFileSync(path.join(root, ".factory/log"), "not a directory");
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => recordAction(root, { action: "idea" })).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toMatch(/action log/);
  });

  it("warns and goes on when its directory is unwritable", () => {
    mkdirSync(path.join(root, ".factory"));
    chmodSync(path.join(root, ".factory"), 0o500);
    const warn = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => recordAction(root, { action: "idea" })).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
