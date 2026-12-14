// @ts-check
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LOG_PATH, queryLog, recordAction, recordMerges } from "../lib/log.mjs";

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

  describe("recordMerges", () => {
    const merged = {
      number: 31,
      title: "Do the thing",
      url: "https://github.com/o/r/pull/31",
      state: "MERGED",
      headRefName: "factory/12-abcdef12-do-the-thing",
      baseRefName: "main",
      mergedAt: "2026-03-04T05:06:07Z",
    };
    const bundleA = "1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d";
    const bundleB = "2b3c4d5e-6f7a-4b2c-9d3e-4f5a6b7c8d9e";
    /** @param {string} id @param {object} fields */
    const record = (id, fields) => {
      mkdirSync(path.join(root, ".factory/bundles"), { recursive: true });
      writeFileSync(
        path.join(root, `.factory/bundles/${id}.json`),
        JSON.stringify({ id, created: "2026-01-01T00:00:00.000Z", idea: null, ...fields }),
      );
    };

    it("logs a merged factory/ PR once, at GitHub's merge time", () => {
      recordMerges(root, [merged]);
      recordMerges(root, [merged]);
      const entries = queryLog(root, { action: "merged" });
      expect(entries).toEqual([
        {
          id: expect.any(Number),
          time: "2026-03-04T05:06:07.000Z",
          action: "merged",
          via: "github",
          bundle: null,
          issue: 12,
          job: null,
          details: {
            number: 31,
            title: "Do the thing",
            url: "https://github.com/o/r/pull/31",
            branch: "factory/12-abcdef12-do-the-thing",
            base: "main",
          },
          source: "pr:31:merged",
        },
      ]);
    });

    it("logs nothing for an open, closed or timeless merged PR, or one outside factory/", () => {
      recordMerges(root, [
        { ...merged, number: 1, state: "OPEN" },
        { ...merged, number: 2, state: "CLOSED" },
        { ...merged, number: 3, mergedAt: undefined },
        { ...merged, number: 4, headRefName: "feature/12-x" },
      ]);
      expect(queryLog(root, { action: "merged" })).toEqual([]);
    });

    it("gives the issue as null when the branch does not name one, and leaves out an unknown base", () => {
      const { baseRefName: _, ...noBase } = merged;
      recordMerges(root, [{ ...noBase, headRefName: "factory/odd" }]);
      const [entry] = queryLog(root, { action: "merged" });
      expect(entry.issue).toBe(null);
      expect(entry.details).not.toHaveProperty("base");
    });

    it("takes the bundle whose record lists the PR over one that holds the issue", () => {
      record(bundleA, { issues: [12] });
      record(bundleB, { issues: [], prs: [31] });
      recordMerges(root, [merged]);
      expect(queryLog(root, { action: "merged" })[0].bundle).toBe(bundleB);
    });

    it("falls back to the bundle holding the issue", () => {
      record(bundleA, { issues: [12] });
      record(bundleB, { issues: [], prs: [99] });
      recordMerges(root, [merged]);
      expect(queryLog(root, { action: "merged" })[0].bundle).toBe(bundleA);
    });
  });
});
