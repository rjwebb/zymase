// @ts-check
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { backfillBundles, backfillCommand } from "../lib/backfill.mjs";
import {
  addToBundle,
  bundleForIssue,
  bundleOf,
  createBundle,
  listBundles,
  readBundle,
} from "../lib/bundle.mjs";
import { LOG_PATH, queryLog } from "../lib/log.mjs";
import { isLogStamp, readDraft, renderDraft, sessionLogStamp } from "../lib/packet.mjs";

const SECTIONS = { "What happens": "It breaks." };

describe("backfillBundles", () => {
  /** @type {string} */
  let root;
  /** @param {string} rel @param {string} text */
  const write = (rel, text) => {
    const file = path.join(root, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  /** @param {string} rel */
  const read = (rel) => readFileSync(path.join(root, rel), "utf8");
  /** @param {{ issue?: number | null, part?: number, of?: number, bundle?: string | null }} [w] */
  const draft = (w = {}) => renderDraft({ title: "T", sections: SECTIONS, ...w });

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "zymase-backfill-"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("gives each file of an old split its own bundle, stamping the idea, drafts and log", () => {
    write(".factory/ideas/slow.md", "loading is slow\n");
    write(".factory/packets/slow.md", "<!-- factory-packet issue=12 part=1 of=2 -->\n# T\n");
    write(".factory/packets/slow-2.md", "<!-- factory-packet part=2 of=2 -->\n# U\n");
    write(".factory/packets/slow.body.md", "posted body\n");
    write(".factory/packets/slow.jsonl", '{"type":"system"}\n');

    const steps = backfillBundles(root);

    const id = bundleOf(read(".factory/ideas/slow.md"));
    expect(id).toBeTruthy();
    expect(read(".factory/ideas/slow.md")).toMatch(/^loading is slow\n\n<!-- zymase-bundle /);
    expect(readDraft(read(".factory/packets/slow.md")).bundle).toBe(id);
    expect(readDraft(read(".factory/packets/slow.md")).issue).toBe(12);
    const other = readDraft(read(".factory/packets/slow-2.md")).bundle;
    expect(other).toBeTruthy();
    expect(other).not.toBe(id);
    expect(read(".factory/packets/slow.body.md")).toBe("posted body\n");
    expect(isLogStamp(read(".factory/packets/slow.jsonl").split("\n")[0])).toBe(true);
    const record = readBundle(root, /** @type {string} */ (id));
    expect(record?.idea).toEqual({ file: ".factory/ideas/slow.md" });
    expect(record?.packets).toEqual([".factory/packets/slow.md"]);
    expect(record?.issues).toEqual([12]);
    expect(record?.logs).toEqual([".factory/packets/slow.jsonl"]);
    const second = readBundle(root, /** @type {string} */ (other));
    expect(second?.idea).toBeNull();
    expect(second?.packets).toEqual([".factory/packets/slow-2.md"]);
    expect(second?.issues).toEqual([]);
    expect(steps.map((s) => s.kind).sort()).toEqual(["draft", "draft", "idea", "log"]);
    expect(listBundles(root)).toHaveLength(2);
    expect(queryLog(root).map((e) => [e.action, e.via, e.details.changes])).toEqual([
      ["backfilled", "cli", 4],
    ]);
  });

  it("reuses the bundle a log is already stamped with, giving its record the idea", () => {
    const { id } = createBundle(root);
    write(".factory/ideas/fetch.md", "don't fetch\n");
    write(".factory/packets/fetch.md", draft());
    write(".factory/packets/fetch.jsonl", `${sessionLogStamp(id)}\n{"type":"system"}\n`);

    const steps = backfillBundles(root);

    expect(bundleOf(read(".factory/ideas/fetch.md"))).toBe(id);
    expect(readDraft(read(".factory/packets/fetch.md")).bundle).toBe(id);
    expect(readBundle(root, id)?.idea).toEqual({ file: ".factory/ideas/fetch.md" });
    expect(readBundle(root, id)?.packets).toEqual([".factory/packets/fetch.md"]);
    expect(steps.every((s) => s.bundle === id && !s.minted)).toBe(true);
    expect(listBundles(root)).toHaveLength(1);
  });

  it("gives a draft from an issue that issue's bundle, minting one when there is none", () => {
    write(".factory/packets/3.md", draft({ issue: 3 }));
    const existing = createBundle(root, { idea: { issue: 8 } }).id;
    write(".factory/packets/8.md", draft({ issue: 8 }));

    backfillBundles(root);

    const three = readDraft(read(".factory/packets/3.md")).bundle;
    expect(readBundle(root, /** @type {string} */ (three))?.idea).toEqual({ issue: 3 });
    expect(readDraft(read(".factory/packets/8.md")).bundle).toBe(existing);
    expect(readBundle(root, existing)?.packets).toEqual([".factory/packets/8.md"]);
  });

  it("lists a run with no bundle in its issue's bundle and leaves result.json alone", () => {
    write(".factory/packets/5.md", draft({ issue: 5 }));
    const result = JSON.stringify({ issue: { number: 5 }, state: "PR_READY" });
    write(".factory/runs/5-2026-12-01T00-00-00-000Z/result.json", result);
    write(
      ".factory/runs/9-2026-12-01T00-00-00-000Z/result.json",
      JSON.stringify({ issue: { number: 9 } }),
    );

    backfillBundles(root);

    const id = /** @type {string} */ (bundleForIssue(root, 5));
    expect(readBundle(root, id)?.runs).toEqual([".factory/runs/5-2026-12-01T00-00-00-000Z"]);
    expect(read(".factory/runs/5-2026-12-01T00-00-00-000Z/result.json")).toBe(result);
    const nine = /** @type {string} */ (bundleForIssue(root, 9));
    expect(readBundle(root, nine)?.idea).toEqual({ issue: 9 });
  });

  it("leaves a run alone that any record lists, even one not holding its issue first", () => {
    const run = ".factory/runs/31-2026-12-01T00-00-00-000Z";
    write(`${run}/result.json`, JSON.stringify({ issue: { number: 31 } }));
    const holder = createBundle(root, { idea: { issue: 31 } }).id;
    const other = createBundle(root).id;
    addToBundle(root, other, "issues", 31);
    addToBundle(root, other, "runs", run);

    expect(backfillBundles(root)).toEqual([]);
    expect(readBundle(root, holder)?.runs).toEqual([]);
  });

  it("leaves stamped artifacts alone, and a second run finds nothing to do", () => {
    const { id } = createBundle(root, { idea: { file: ".factory/ideas/done.md" } });
    const idea = `done\n\n<!-- zymase-bundle ${id} -->\n`;
    write(".factory/ideas/done.md", idea);
    const stamped = draft({ bundle: id });
    write(".factory/packets/done.md", stamped);
    write(".factory/ideas/old.md", "old idea\n");

    expect(backfillBundles(root).map((s) => s.file)).toEqual([".factory/ideas/old.md"]);
    expect(read(".factory/ideas/done.md")).toBe(idea);
    expect(read(".factory/packets/done.md")).toBe(stamped);
    expect(backfillBundles(root)).toEqual([]);
  });

  it("writes nothing in a dry run, and says what it would do", () => {
    write(".factory/ideas/slow.md", "loading is slow\n");
    write(".factory/packets/slow.md", draft());
    write(".factory/packets/4.md", draft({ issue: 4 }));
    write(
      ".factory/runs/4-2026-12-01T00-00-00-000Z/result.json",
      JSON.stringify({ issue: { number: 4 } }),
    );

    const steps = backfillBundles(root, { dryRun: true });

    expect(steps.map((s) => [s.kind, s.file])).toEqual([
      ["idea", ".factory/ideas/slow.md"],
      ["draft", ".factory/packets/4.md"],
      ["draft", ".factory/packets/slow.md"],
      ["run", ".factory/runs/4-2026-12-01T00-00-00-000Z"],
    ]);
    // The run joins the bundle the dry run would mint for its issue's draft.
    expect(steps[3].bundle).toBe(steps[1].bundle);
    expect(steps[2].bundle).toBe(steps[0].bundle);
    expect(read(".factory/ideas/slow.md")).toBe("loading is slow\n");
    expect(readDraft(read(".factory/packets/slow.md")).bundle).toBeNull();
    expect(listBundles(root)).toEqual([]);
  });
});

describe("backfillCommand", () => {
  /** @type {string} */
  let root;
  const old = "1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d";
  /** @param {string} rel @param {string} text */
  const write = (rel, text) => {
    const file = path.join(root, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  /** @param {{ dryRun?: boolean }} opts */
  const run = (opts) => {
    /** @type {string[]} */
    const out = [];
    /** @type {string[]} */
    const err = [];
    const code = backfillCommand(opts, { out: (t) => out.push(t), err: (t) => err.push(t) });
    return { code, out, err };
  };

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "zymase-backfill-cmd-"));
    mkdirSync(path.join(root, ".git"));
    vi.spyOn(process, "cwd").mockReturnValue(root);
    write(
      `.factory/bundles/${old}.json`,
      JSON.stringify({ id: old, created: "2026-01-01T09:00:00.000Z", idea: { issue: 3 } }),
    );
    write(".factory/ideas/slow.md", "loading is slow\n");
    write(
      ".factory/runs/3-2026-02-01T10-00-00-000Z/result.json",
      JSON.stringify({ state: "PR_READY", bundle: old, issue: { number: 3 } }),
    );
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  });

  it("imports past work into the action log after giving artifacts their bundles", () => {
    const { code, out } = run({});
    expect(code).toBe(0);
    const id = bundleOf(readFileSync(path.join(root, ".factory/ideas/slow.md"), "utf8"));
    const imported = queryLog(root).filter((e) => e.via === "import");
    expect(imported.length).toBeGreaterThan(0);
    expect(out.at(-1)).toBe(
      `zymase backfill: imported ${imported.length} entries of past work into the action log (${LOG_PATH})`,
    );
    expect(queryLog(root, { action: "bundle-created", bundle: old })).toHaveLength(1);
    expect(queryLog(root, { action: "build-started", issue: 3 })[0]).toMatchObject({
      time: "2026-02-01T10:00:00.000Z",
      via: "import",
      bundle: old,
    });
    expect(queryLog(root, { action: "idea" })[0]).toMatchObject({ via: "import", bundle: id });
    expect(queryLog(root, { action: "backfilled" })).toHaveLength(1);

    expect(run({}).out.at(-1)).toBe(
      `zymase backfill: imported 0 entries of past work into the action log (${LOG_PATH})`,
    );
    expect(queryLog(root).filter((e) => e.via === "import")).toHaveLength(imported.length);
  });

  it("writes no log in a dry run, and says how many entries it would import", () => {
    const { code, out } = run({ dryRun: true });
    expect(code).toBe(0);
    expect(out.at(-1)).toMatch(
      /^zymase backfill: would import [1-9]\d* entries of past work into the action log$/,
    );
    expect(existsSync(path.join(root, LOG_PATH))).toBe(false);
  });
});
