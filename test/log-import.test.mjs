// @ts-check
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bundleLine } from "../lib/bundle.mjs";
import { importPast, queryLog } from "../lib/log.mjs";
import { renderDraft, sessionLogStamp } from "../lib/packet.mjs";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const RUN1 = "12-2026-03-01T10-20-30-400Z";
const RUN2 = "13-2026-03-02T11-00-00-000Z";
const IDEA_MTIME = new Date("2026-01-05T00:00:00.000Z");
const DRAFT_MTIME = new Date("2026-01-06T00:00:00.000Z");
const LOG_MTIME = new Date("2026-01-07T00:00:00.000Z");
const RESULT_MTIME = new Date("2026-03-01T11:00:00.000Z");

/** @param {string} id @param {Record<string, unknown>} fields */
const record = (id, fields) => ({
  id,
  created: "2026-01-01T00:00:00.000Z",
  idea: null,
  packets: [],
  issues: [],
  logs: [],
  images: [],
  runs: [],
  branches: [],
  worktrees: [],
  prs: [],
  archived: null,
  draft: null,
  ...fields,
});

describe("importPast", () => {
  /** @type {string} */
  let root;
  /** @param {string} rel @param {string} text @param {Date} [mtime] */
  const write = (rel, text, mtime) => {
    const file = path.join(root, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
    if (mtime) utimesSync(file, mtime, mtime);
  };

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "zymase-log-import-"));
    write(
      `.factory/bundles/${A}.json`,
      JSON.stringify(
        record(A, {
          idea: { file: ".factory/ideas/slow.md" },
          archived: "2026-02-01T00:00:00.000Z",
        }),
      ),
    );
    write(
      `.factory/bundles/${B}.json`,
      JSON.stringify(
        record(B, {
          created: "2026-01-02T00:00:00.000Z",
          idea: { issue: 12 },
          queue: [{ issue: 12, approved: "2026-02-28T09:00:00.000Z", opts: {} }],
        }),
      ),
    );
    write(
      `.factory/runs/${RUN1}/result.json`,
      JSON.stringify({ issue: { number: 12 }, state: "PR_READY", bundle: B }),
      RESULT_MTIME,
    );
    mkdirSync(path.join(root, ".factory/runs", RUN2), { recursive: true });
    write(".factory/ideas/slow.md", `loading is slow\n\n${bundleLine(A)}\n`, IDEA_MTIME);
    write(
      ".factory/packets/slow.md",
      renderDraft({ title: "T", sections: { "What happens": "It is slow." }, bundle: A, issue: 7 }),
      DRAFT_MTIME,
    );
    write(".factory/packets/slow.body.md", "posted body\n", DRAFT_MTIME);
    write(".factory/packets/slow.jsonl", `${sessionLogStamp(A)}\n{"type":"system"}\n`, LOG_MTIME);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  });

  /** @param {string} action */
  const only = (action) => {
    const found = queryLog(root, { action });
    expect(found).toHaveLength(1);
    return found[0];
  };

  it("imports recorded times exactly and file times as approximate", () => {
    const added = importPast(root);
    const entries = queryLog(root);
    expect(added).toBe(entries.length);
    expect(entries.every((e) => e.via === "import" && e.source)).toBe(true);

    const created = queryLog(root, { action: "bundle-created" });
    expect(created.map((e) => [e.time, e.bundle, e.details?.idea, e.source])).toEqual([
      ["2026-01-02T00:00:00.000Z", B, { issue: 12 }, `bundle:${B}:created`],
      ["2026-01-01T00:00:00.000Z", A, { file: ".factory/ideas/slow.md" }, `bundle:${A}:created`],
    ]);
    expect(only("archived")).toMatchObject({
      time: "2026-02-01T00:00:00.000Z",
      bundle: A,
      source: `bundle:${A}:archived`,
    });
    expect(only("build-approved")).toMatchObject({
      time: "2026-02-28T09:00:00.000Z",
      bundle: B,
      issue: 12,
      source: `bundle:${B}:queue:12:2026-02-28T09:00:00.000Z`,
    });
    const started = queryLog(root, { action: "build-started" });
    expect(started.map((e) => [e.time, e.issue, e.bundle, e.source])).toEqual([
      ["2026-03-02T11:00:00.000Z", 13, null, `run:${RUN2}:started`],
      ["2026-03-01T10:20:30.400Z", 12, B, `run:${RUN1}:started`],
    ]);
    expect(only("build-finished")).toMatchObject({
      time: RESULT_MTIME.toISOString(),
      issue: 12,
      bundle: B,
      details: { state: "PR_READY", approximate: true },
      source: `run:${RUN1}:finished`,
    });

    const idea = only("idea");
    expect(idea).toMatchObject({
      bundle: A,
      details: { approximate: true, file: ".factory/ideas/slow.md" },
      source: "idea:.factory/ideas/slow.md:created",
    });
    expect(idea.time <= IDEA_MTIME.toISOString()).toBe(true);
    const draft = only("draft-finished");
    expect(draft).toMatchObject({
      bundle: A,
      issue: 7,
      details: { approximate: true, file: ".factory/packets/slow.md", part: 1 },
      source: "draft:.factory/packets/slow.md:created",
    });
    expect(draft.time <= DRAFT_MTIME.toISOString()).toBe(true);
    expect(only("drafting-session")).toMatchObject({
      time: LOG_MTIME.toISOString(),
      bundle: A,
      details: { approximate: true, file: ".factory/packets/slow.jsonl" },
      source: `session-log:.factory/packets/slow.jsonl:${LOG_MTIME.toISOString()}`,
    });

    const fileDated = new Set([
      "build-finished",
      "idea",
      "idea-edited",
      "draft-finished",
      "draft-edited",
      "drafting-session",
    ]);
    for (const e of entries)
      expect([e.action, e.details?.approximate === true]).toEqual([
        e.action,
        fileDated.has(e.action),
      ]);
  });

  it("adds nothing the second time", () => {
    const first = importPast(root);
    expect(first).toBeGreaterThan(0);
    expect(importPast(root)).toBe(0);
    expect(queryLog(root)).toHaveLength(first);
  });

  it("adds a new draft-edited entry when the draft changes later, keeping the first", () => {
    importPast(root);
    const before = queryLog(root, { action: "draft-edited" });
    // Later than now, so that it is later than the draft's creation on every platform.
    const later = new Date("2099-01-01T00:00:00.000Z");
    utimesSync(path.join(root, ".factory/packets/slow.md"), later, later);

    expect(importPast(root)).toBe(1);
    const after = queryLog(root, { action: "draft-edited" });
    expect(after).toHaveLength(before.length + 1);
    expect(after[0]).toMatchObject({
      time: later.toISOString(),
      bundle: A,
      details: { approximate: true, file: ".factory/packets/slow.md" },
      source: `draft:.factory/packets/slow.md:modified:${later.toISOString()}`,
    });
    expect(after.slice(1)).toEqual(before);
  });

  it("does not change the files it reads, their modified times included", () => {
    const file = path.join(root, ".factory/packets/slow.md");
    importPast(root);
    expect(statSync(file).mtime.toISOString()).toBe(DRAFT_MTIME.toISOString());
  });

  it("skips a malformed record with one warning naming it, and imports the rest", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const bad = "33333333-3333-4333-8333-333333333333";
    write(`.factory/bundles/${bad}.json`, "{ not json");

    expect(importPast(root)).toBeGreaterThan(0);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain(`.factory/bundles/${bad}.json`);
    expect(queryLog(root, { action: "bundle-created" })).toHaveLength(2);
  });

  it("with dryRun, counts what it would add and writes no database", () => {
    const count = importPast(root, { dryRun: true });
    expect(count).toBeGreaterThan(0);
    expect(queryLog(root)).toEqual([]);
    expect(importPast(root)).toBe(count);
    expect(importPast(root, { dryRun: true })).toBe(0);
  });
});
