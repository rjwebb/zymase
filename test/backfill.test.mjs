// @ts-check
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { backfillBundles } from "../lib/backfill.mjs";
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

  it("stamps an idea and its split's drafts and log with one new bundle", () => {
    write(".factory/ideas/slow.md", "loading is slow\n");
    write(".factory/packets/slow.md", draft({ part: 1, of: 2, issue: 12 }));
    write(".factory/packets/slow-2.md", draft({ part: 2, of: 2 }));
    write(".factory/packets/slow.body.md", "posted body\n");
    write(".factory/packets/slow.jsonl", '{"type":"system"}\n');

    const steps = backfillBundles(root);

    const id = bundleOf(read(".factory/ideas/slow.md"));
    expect(id).toBeTruthy();
    expect(read(".factory/ideas/slow.md")).toMatch(/^loading is slow\n\n<!-- zymase-bundle /);
    expect(readDraft(read(".factory/packets/slow.md")).bundle).toBe(id);
    expect(readDraft(read(".factory/packets/slow.md")).issue).toBe(12);
    expect(readDraft(read(".factory/packets/slow-2.md")).bundle).toBe(id);
    expect(read(".factory/packets/slow.body.md")).toBe("posted body\n");
    expect(isLogStamp(read(".factory/packets/slow.jsonl").split("\n")[0])).toBe(true);
    const record = readBundle(root, /** @type {string} */ (id));
    expect(record?.idea).toEqual({ file: ".factory/ideas/slow.md" });
    expect(record?.packets).toEqual([".factory/packets/slow.md", ".factory/packets/slow-2.md"]);
    expect(record?.issues).toEqual([12]);
    expect(record?.logs).toEqual([".factory/packets/slow.jsonl"]);
    expect(steps.map((s) => s.kind)).toEqual(["idea", "draft", "draft", "log"]);
    expect(listBundles(root)).toHaveLength(1);
    // Recording it makes the log, which imports past work too (lib/log.mjs).
    expect(
      queryLog(root, { action: "backfilled" }).map((e) => [e.action, e.via, e.details]),
    ).toEqual([["backfilled", "cli", { made: [id], changes: 4 }]]);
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

describe("zymase backfill", () => {
  const script = path.join(import.meta.dirname, "..", "bin", "zymase.mjs");
  /** @type {string} */
  let root;
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "zymase-backfill-cmd-"));
    mkdirSync(path.join(root, ".git"));
    mkdirSync(path.join(root, ".factory/ideas"), { recursive: true });
    writeFileSync(path.join(root, ".factory/ideas/slow.md"), "loading is slow\n");
    const written = new Date("2026-11-01T00:00:00.000Z");
    utimesSync(path.join(root, ".factory/ideas/slow.md"), written, written);
    mkdirSync(path.join(root, ".factory/runs/5-2026-12-01T00-00-00-000Z"), { recursive: true });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  /** @param {string[]} args */
  const run = (...args) =>
    spawnSync(process.execPath, [script, "backfill", ...args], {
      cwd: root,
      encoding: "utf8",
      timeout: 20_000,
    });

  it("imports past work into the action log, once, and prints the count", () => {
    const r = run();
    expect(r.status).toBe(0);
    const imported = queryLog(root).filter((e) => e.via === "import");
    // Stamping the idea with its bundle line changes it, so it was last changed then.
    expect(imported.map((e) => e.action).sort()).toEqual([
      "build-started",
      "bundle-created",
      "idea",
      "idea-edited",
    ]);
    expect(queryLog(root, { action: "idea" })[0].time <= "2026-11-01T00:00:00.000Z").toBe(true);
    expect(queryLog(root, { action: "build-started" })[0]).toMatchObject({
      time: "2026-12-01T00:00:00.000Z",
      issue: 5,
      source: "run:5-2026-12-01T00-00-00-000Z:started",
    });
    expect(r.stdout).toMatch(
      /^stamped \.factory\/ideas\/slow\.md with bundle \S+ \(new\)\nzymase backfill: imported 4 past actions into the action log\n$/,
    );
    const again = run();
    expect(again.stdout).toBe(
      "zymase backfill: every idea, draft, log and run has a bundle\n" +
        "zymase backfill: imported 0 past actions into the action log\n",
    );
    expect(queryLog(root).filter((e) => e.via === "import")).toHaveLength(4);
  });

  it("with --dry-run, says what it would import and writes no log", () => {
    const r = run("--dry-run");
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(
      /^would stamp \.factory\/ideas\/slow\.md with bundle \S+ \(new\)\nzymase backfill: would import 2 past actions into the action log\nzymase backfill: dry run, 1 changes; nothing written\n$/,
    );
    expect(existsSync(path.join(root, LOG_PATH))).toBe(false);
  });
});
