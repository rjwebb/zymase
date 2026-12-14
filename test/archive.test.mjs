// @ts-check
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { archiveBundle } from "../lib/archive.mjs";
import {
  addToBundle,
  bundleForIssue,
  createBundle,
  newBundleId,
  readBundle,
} from "../lib/bundle.mjs";
import { queryLog } from "../lib/log.mjs";

/**
 * A stub gh that records its calls, answers `repo view`, and fails
 * `issue close` for the issues in `failing`.
 * @param {number[]} [failing]
 */
const stubGh = (failing = []) => {
  /** @type {string[][]} */
  const calls = [];
  /** @param {string[]} args */
  const gh = (...args) => {
    calls.push(args);
    if (args[0] === "repo" && args[1] === "view") return '{"nameWithOwner":"o/r"}';
    if (args[0] === "issue" && args[1] === "close" && failing.includes(Number(args[2])))
      throw Object.assign(new Error("gh failed"), { stderr: "HTTP 502: bad gateway\n" });
    return "";
  };
  return { gh, calls };
};

describe("archiveBundle", () => {
  /** @type {string} */
  let root;
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "zymase-archive-"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("archives by ID and closes the idea's issue and each listed issue as not planned", async () => {
    const { id } = createBundle(root, { idea: { issue: 4 } });
    addToBundle(root, id, "issues", 7);
    addToBundle(root, id, "prs", 9);
    const { gh, calls } = stubGh();
    const r = await archiveBundle(root, { id }, { archived: true, gh });
    expect(typeof r.bundle.archived).toBe("string");
    expect(readBundle(root, id)?.archived).toBe(r.bundle.archived);
    expect(r.closed).toEqual([4, 7]);
    expect(r.errors).toEqual([]);
    const closes = calls.filter((c) => c[0] === "issue");
    expect(closes).toEqual([
      ["issue", "close", "4", "-R", "o/r", "--reason", "not planned"],
      ["issue", "close", "7", "-R", "o/r", "--reason", "not planned"],
    ]);
    expect(calls.some((c) => c[0] === "pr")).toBe(false);
    expect(calls.some((c) => c.includes("comment") || c.includes("--comment"))).toBe(false);
    expect(calls.some((c) => c.includes("edit"))).toBe(false);
  });

  it("archives by issue number, minting a bundle when the issue has none", async () => {
    const { gh, calls } = stubGh();
    const r = await archiveBundle(root, { issue: 12 }, { archived: true, gh });
    expect(r.bundle.idea).toEqual({ issue: 12 });
    expect(bundleForIssue(root, 12)).toBe(r.bundle.id);
    expect(readBundle(root, r.bundle.id)?.archived).toBeTruthy();
    expect(r.closed).toEqual([12]);
    expect(calls).toContainEqual(["issue", "close", "12", "-R", "o/r", "--reason", "not planned"]);
  });

  it("uses the bundle an issue already belongs to", async () => {
    const { id } = createBundle(root, { idea: { file: ".factory/ideas/x.md" } });
    addToBundle(root, id, "issues", 30);
    const { gh } = stubGh();
    const r = await archiveBundle(root, { issue: 30 }, { archived: true, gh });
    expect(r.bundle.id).toBe(id);
  });

  it("leaves the record archived and reports the error when gh fails", async () => {
    const { id } = createBundle(root, { idea: { issue: 4 } });
    addToBundle(root, id, "issues", 7);
    const { gh } = stubGh([4]);
    const r = await archiveBundle(root, { id }, { archived: true, gh });
    expect(readBundle(root, id)?.archived).toBeTruthy();
    expect(r.closed).toEqual([7]);
    expect(r.errors).toEqual([{ issue: 4, error: "HTTP 502: bad gateway" }]);
  });

  it("unarchives without calling gh", async () => {
    const { id } = createBundle(root, { idea: { issue: 4 } });
    const { gh, calls } = stubGh();
    await archiveBundle(root, { id }, { archived: true, gh });
    calls.length = 0;
    const r = await archiveBundle(root, { id }, { archived: false, gh });
    expect(r.bundle.archived).toBeNull();
    expect(readBundle(root, id)?.archived).toBeNull();
    expect(r.closed).toEqual([]);
    expect(calls).toEqual([]);
    expect(
      queryLog(root, { bundle: id })
        .filter((e) => e.via !== "import")
        .map((e) => [e.action, e.via, e.issue, e.details]),
    ).toEqual([
      ["unarchived", "cli", 4, null],
      ["archived", "cli", 4, { closed: [4], failed: [] }],
    ]);
  });

  it("throws for an ID with no record", async () => {
    const { gh, calls } = stubGh();
    await expect(
      archiveBundle(root, { id: newBundleId() }, { archived: true, gh }),
    ).rejects.toThrow(/no bundle/);
    expect(calls).toEqual([]);
  });
});
