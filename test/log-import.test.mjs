// @ts-check
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bundleLine } from "../lib/bundle.mjs";
import { importPast, queryLog } from "../lib/log.mjs";
import { renderDraft, sessionLogStamp } from "../lib/packet.mjs";

const A = "1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d";
const B = "2b3c4d5e-6f7a-4b2c-9d3e-4f5a6b7c8d9e";
const RUN_DONE = "12-2026-03-01T10-00-00-000Z";
const RUN_OPEN = "13-2026-03-02T11-30-15-250Z";

/** @param {string} iso */
const at = (iso) => new Date(iso);

describe("importPast", () => {
  /** @type {string} */
  let root;
  /** @param {string} rel @param {string} text @param {string} [mtime] */
  const write = (rel, text, mtime) => {
    const file = path.join(root, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
    if (mtime) utimesSync(file, at(mtime), at(mtime));
  };
  /** @param {string} rel @param {string} mtime */
  const touch = (rel, mtime) => utimesSync(path.join(root, rel), at(mtime), at(mtime));
  /** @param {string} rel */
  const mtimeOf = (rel) => statSync(path.join(root, rel)).mtime.toISOString();
  /** @param {string} source */
  const bySource = (source) => queryLog(root).find((e) => e.source === source);

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "zymase-log-import-"));
    write(
      `.factory/bundles/${A}.json`,
      JSON.stringify({
        id: A,
        created: "2026-01-01T09:00:00.000Z",
        idea: { file: ".factory/ideas/slow.md" },
        packets: [".factory/packets/slow.md"],
        issues: [12],
        archived: "2026-04-01T12:00:00.000Z",
      }),
    );
    write(
      `.factory/bundles/${B}.json`,
      JSON.stringify({
        id: B,
        created: "2026-01-05T09:00:00.000Z",
        idea: { issue: 13 },
        issues: [13],
        archived: null,
        queue: [{ issue: 13, approved: "2026-02-20T08:00:00.000Z", opts: {} }],
      }),
    );
    write(
      `.factory/runs/${RUN_DONE}/result.json`,
      JSON.stringify({ state: "PR_READY", bundle: A, issue: { number: 12 } }),
      "2026-03-01T10:20:00.000Z",
    );
    mkdirSync(path.join(root, ".factory/runs", RUN_OPEN), { recursive: true });
    // The idea and draft are dated after their creation, as a file edited later is: a
    // file's creation time cannot be set, and is moved back to an earlier modified time.
    write(
      ".factory/ideas/slow.md",
      `loading is slow\n\n${bundleLine(A)}\n`,
      "2030-01-02T00:00:00.000Z",
    );
    write(
      ".factory/packets/slow.md",
      renderDraft({
        title: "Slow",
        sections: { "What happens": "It is slow." },
        issue: 12,
        bundle: A,
      }),
      "2030-01-10T00:00:00.000Z",
    );
    write(".factory/packets/slow.body.md", "posted body\n", "2026-01-11T00:00:00.000Z");
    write(
      ".factory/packets/slow.jsonl",
      `${sessionLogStamp(A)}\n{"type":"system"}\n`,
      "2026-01-09T00:00:00.000Z",
    );
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  });

  it("imports bundle records, runs and file times, marking file-dated entries approximate", () => {
    const added = importPast(root);
    const entries = queryLog(root);
    expect(added).toBe(entries.length);
    expect(entries.every((e) => e.via === "import" && e.source)).toBe(true);

    const exact = entries
      .filter((e) => !e.details?.approximate)
      .map((e) => [e.source, e.time, e.action, e.bundle, e.issue])
      .sort();
    expect(exact).toEqual(
      [
        [`bundle:${A}:created`, "2026-01-01T09:00:00.000Z", "bundle-created", A, null],
        [`bundle:${A}:archived`, "2026-04-01T12:00:00.000Z", "archived", A, null],
        [`bundle:${B}:created`, "2026-01-05T09:00:00.000Z", "bundle-created", B, null],
        [
          `bundle:${B}:queue:13:2026-02-20T08:00:00.000Z`,
          "2026-02-20T08:00:00.000Z",
          "build-approved",
          B,
          13,
        ],
        [`run:${RUN_DONE}:started`, "2026-03-01T10:00:00.000Z", "build-started", A, 12],
        [`run:${RUN_OPEN}:started`, "2026-03-02T11:30:15.250Z", "build-started", null, 13],
      ].sort(),
    );
    expect(bySource(`bundle:${A}:created`)?.details).toMatchObject({
      idea: { file: ".factory/ideas/slow.md" },
    });
    expect(bySource(`bundle:${B}:created`)?.details).toMatchObject({ idea: { issue: 13 } });

    const approximate = entries.filter((e) => e.details?.approximate === true);
    expect(approximate.map((e) => e.action).sort()).toEqual([
      "build-finished",
      "draft-edited",
      "draft-finished",
      "drafting-session",
      "idea",
      "idea-edited",
    ]);
    expect(approximate.every((e) => typeof e.details?.file === "string")).toBe(true);

    expect(bySource(`run:${RUN_DONE}:finished`)).toMatchObject({
      time: "2026-03-01T10:20:00.000Z",
      action: "build-finished",
      bundle: A,
      issue: 12,
      details: { state: "PR_READY", approximate: true },
    });
    const idea = bySource("idea:.factory/ideas/slow.md:created");
    expect(idea).toMatchObject({ action: "idea", bundle: A });
    expect(String(idea?.time) <= "2030-01-02T00:00:00.000Z").toBe(true);
    expect(
      bySource(`idea:.factory/ideas/slow.md:modified:${mtimeOf(".factory/ideas/slow.md")}`),
    ).toMatchObject({ action: "idea-edited", time: "2030-01-02T00:00:00.000Z", bundle: A });

    const draft = bySource("draft:.factory/packets/slow.md:created");
    expect(draft).toMatchObject({ action: "draft-finished", bundle: A, issue: 12 });
    expect(draft?.details).toMatchObject({ approximate: true });
    expect(draft?.details).not.toHaveProperty("part");
    expect(String(draft?.time) <= "2030-01-10T00:00:00.000Z").toBe(true);
    expect(
      bySource("draft:.factory/packets/slow.md:modified:2030-01-10T00:00:00.000Z"),
    ).toMatchObject({ action: "draft-edited", time: "2030-01-10T00:00:00.000Z", bundle: A });
    expect(entries.some((e) => String(e.source).includes("slow.body.md"))).toBe(false);

    expect(
      bySource("session-log:.factory/packets/slow.jsonl:2026-01-09T00:00:00.000Z"),
    ).toMatchObject({ action: "drafting-session", time: "2026-01-09T00:00:00.000Z", bundle: A });
  });

  it("adds nothing when run again", () => {
    const first = importPast(root);
    expect(first).toBeGreaterThan(0);
    expect(importPast(root)).toBe(0);
    expect(queryLog(root)).toHaveLength(first);
  });

  it("adds a new draft-edited entry after a later change, keeping the earlier one", () => {
    const first = importPast(root);
    touch(".factory/packets/slow.md", "2030-02-01T00:00:00.000Z");
    expect(importPast(root)).toBe(1);
    expect(
      queryLog(root, { action: "draft-edited" })
        .map((e) => e.time)
        .sort(),
    ).toEqual(["2030-01-10T00:00:00.000Z", "2030-02-01T00:00:00.000Z"]);
    expect(queryLog(root)).toHaveLength(first + 1);
  });

  it("skips a malformed record with one warning naming it", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    write(".factory/bundles/3c4d5e6f-7a8b-4c3d-8e4f-5a6b7c8d9e0f.json", "{ not json");
    importPast(root);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toMatch(/3c4d5e6f-7a8b-4c3d-8e4f-5a6b7c8d9e0f\.json/);
    expect(queryLog(root, { action: "bundle-created" })).toHaveLength(2);
  });
});
