// @ts-check
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listBundles, queueOf, readBundle } from "../lib/bundle.mjs";
import { queryLog, recordAction } from "../lib/log.mjs";
import { isLogStamp, readDraft, sessionLogStamp } from "../lib/packet.mjs";
import { unsplitCommand } from "../lib/unsplit.mjs";

const OLD = "1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d";
const RUN10 = ".factory/runs/10-2026-12-01T00-00-00-000Z";
const RUN11 = ".factory/runs/11-2026-12-02T00-00-00-000Z";
const RUN99 = ".factory/runs/99-2026-12-03T00-00-00-000Z";

describe("unsplitCommand", () => {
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
  /** @param {{ dryRun?: boolean }} opts */
  const run = (opts) => {
    /** @type {string[]} */
    const out = [];
    /** @type {string[]} */
    const err = [];
    const code = unsplitCommand(opts, { out: (t) => out.push(t), err: (t) => err.push(t) });
    return { code, out, err };
  };
  /** Every file under the checkout, with its text. */
  const snapshot = () => {
    /** @type {Record<string, string>} */
    const files = {};
    /** @param {string} dir */
    const walk = (dir) => {
      for (const name of readdirSync(dir)) {
        const file = path.join(dir, name);
        if (statSync(file).isDirectory()) walk(file);
        else files[path.relative(root, file)] = readFileSync(file, "utf8");
      }
    };
    walk(root);
    return files;
  };

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "zymase-unsplit-"));
    mkdirSync(path.join(root, ".git"));
    vi.spyOn(process, "cwd").mockReturnValue(root);
    write(
      ".factory/packets/slow.md",
      `<!-- factory-packet bundle=${OLD} issue=10 part=1 of=3 -->\n# Part one\n\n## What happens\n\nFirst. Then #part-3.\n`,
    );
    write(
      ".factory/packets/slow-2.md",
      `<!-- factory-packet bundle=${OLD} issue=11 part=2 of=3 -->\n# Part two\n\n## What happens\n\nAfter #part-1.\n`,
    );
    write(
      ".factory/packets/slow-3.md",
      `<!-- factory-packet bundle=${OLD} part=3 of=3 -->\n# Part three\n\n## What happens\n\nLast.\n\n## Blocked by\n\n#part-2\n`,
    );
    write(".factory/packets/slow.jsonl", `${sessionLogStamp(OLD)}\n{"type":"system"}\n`);
    write(".factory/packets/slow.images/image-1.png", "png");
    write(".factory/packets/slow.images/.zymase-bundle", `${OLD}\n`);
    write(
      `${RUN10}/result.json`,
      JSON.stringify({ issue: { number: 10 }, bundle: OLD, branch: "factory/10-1a2b3c4d-one" }),
    );
    write(
      `${RUN11}/result.json`,
      JSON.stringify({
        issue: { number: 11 },
        bundle: OLD,
        branch: "factory/11-1a2b3c4d-two",
        worktree: path.join(root, ".claude/worktrees/factory-11-1a2b3c4d"),
      }),
    );
    write(`${RUN11}/issue.json`, JSON.stringify({ number: 11, bundle: OLD }));
    write(`${RUN11}/images/.zymase-bundle`, `${OLD}\n`);
    write(`${RUN99}/result.json`, JSON.stringify({ issue: { number: 99 }, bundle: OLD }));
    write(
      `.factory/bundles/${OLD}.json`,
      JSON.stringify({
        id: OLD,
        created: "2026-11-01T00:00:00.000Z",
        idea: { file: ".factory/ideas/slow.md" },
        packets: [
          ".factory/packets/slow.md",
          ".factory/packets/slow-2.md",
          ".factory/packets/slow-3.md",
        ],
        issues: [10, 11],
        logs: [".factory/packets/slow.jsonl"],
        images: [".factory/packets/slow.images"],
        runs: [RUN10, RUN11, RUN99],
        branches: ["factory/10-1a2b3c4d-one", "factory/11-1a2b3c4d-two"],
        worktrees: [".claude/worktrees/factory-11-1a2b3c4d"],
        prs: [21],
        archived: null,
        draft: null,
        queue: [{ issue: 11, approved: "2026-12-04T00:00:00.000Z", opts: { budget: "5" } }],
      }),
    );
    recordAction(root, {
      action: "build-finished",
      via: "cli",
      bundle: OLD,
      issue: 11,
      details: { state: "PR_READY", pr: "https://github.com/o/r/pull/21" },
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  });

  it("makes each part of a split its own bundle", () => {
    const { code, out } = run({});
    expect(code).toBe(0);
    expect(out.at(-1)).toBe("zymase unsplit: 1 splits made into 3 bundles");
    expect(out).toContain(`left run ${RUN99} in bundle ${OLD}`);

    const records = listBundles(root);
    expect(records).toHaveLength(3);
    const two = /** @type {string} */ (readDraft(read(".factory/packets/slow-2.md")).bundle);
    const three = /** @type {string} */ (readDraft(read(".factory/packets/slow-3.md")).bundle);
    expect(readDraft(read(".factory/packets/slow.md")).bundle).toBe(OLD);
    expect(new Set([OLD, two, three]).size).toBe(3);

    const rec = readBundle(root, two);
    expect(rec?.idea).toBeNull();
    expect(rec?.from).toEqual({ file: ".factory/ideas/slow.md" });
    expect(rec?.packets).toEqual([".factory/packets/slow-2.md"]);
    expect(rec?.issues).toEqual([11]);
    expect(rec?.runs).toEqual([RUN11]);
    expect(rec?.branches).toEqual(["factory/11-1a2b3c4d-two"]);
    expect(rec?.worktrees).toEqual([".claude/worktrees/factory-11-1a2b3c4d"]);
    expect(rec?.prs).toEqual([21]);
    expect(rec && queueOf(rec).map((e) => e.issue)).toEqual([11]);
    expect(rec?.logs).toEqual([".factory/packets/slow-2.jsonl"]);
    expect(rec?.images).toEqual([".factory/packets/slow-2.images"]);

    const old = readBundle(root, OLD);
    expect(old?.packets).toEqual([".factory/packets/slow.md"]);
    expect(old?.issues).toEqual([10]);
    expect(old?.runs).toEqual([RUN10, RUN99]);
    expect(old?.prs).toEqual([]);
    expect(old && queueOf(old)).toEqual([]);
    expect(readBundle(root, three)?.packets).toEqual([".factory/packets/slow-3.md"]);

    expect(JSON.parse(read(`${RUN11}/result.json`)).bundle).toBe(two);
    expect(JSON.parse(read(`${RUN11}/issue.json`)).bundle).toBe(two);
    expect(read(`${RUN11}/images/.zymase-bundle`)).toBe(`${two}\n`);
    expect(JSON.parse(read(`${RUN10}/result.json`)).bundle).toBe(OLD);

    const log = read(".factory/packets/slow-2.jsonl").split("\n");
    expect(isLogStamp(log[0]) && JSON.parse(log[0]).bundle).toBe(two);
    expect(log[1]).toBe('{"type":"system"}');
    expect(read(".factory/packets/slow-2.images/image-1.png")).toBe("png");
    expect(read(".factory/packets/slow-2.images/.zymase-bundle")).toBe(`${two}\n`);

    for (const name of ["slow.md", "slow-2.md", "slow-3.md"])
      expect(read(`.factory/packets/${name}`)).not.toMatch(/part=|of=|#part-/);
    expect(read(".factory/packets/slow-3.md")).toContain("## Blocked by\n\n#11\n");
    expect(read(".factory/packets/slow.md")).toContain("Then #draft-slow-3.");
    expect(read(".factory/packets/slow-2.md")).toContain("After #10.");
    expect(readDraft(read(".factory/packets/slow-2.md")).issue).toBe(11);

    expect(queryLog(root, { action: "unsplit" })[0]).toMatchObject({
      via: "cli",
      details: { made: [two, three] },
    });

    const again = run({});
    expect(again.out).toEqual(["zymase unsplit: no split bundles"]);
    expect(listBundles(root)).toHaveLength(3);
  });

  it("writes nothing in a dry run, and says what it would do", () => {
    const before = snapshot();
    const { code, out } = run({ dryRun: true });
    expect(code).toBe(0);
    expect(snapshot()).toEqual(before);
    expect(out.filter((l) => l.includes("would make bundle"))).toHaveLength(2);
    expect(out.at(-1)).toMatch(/^zymase unsplit: dry run, \d+ changes; nothing written$/);
    expect(existsSync(path.join(root, ".factory/packets/slow-2.jsonl"))).toBe(false);
  });

  it("skips a split with a part that has no bundle ID", () => {
    write(".factory/packets/slow-3.md", "<!-- factory-packet part=3 of=3 -->\n# Part three\n");
    const { out } = run({});
    expect(out).toEqual([
      "skipped slow: run zymase backfill first",
      "zymase unsplit: no split bundles",
    ]);
    expect(listBundles(root)).toHaveLength(1);
  });

  it("exits 1 outside a checkout", () => {
    rmSync(path.join(root, ".git"), { recursive: true });
    expect(run({}).code).toBe(1);
  });
});
