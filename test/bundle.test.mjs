// @ts-check
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  addToBundle,
  bundleFile,
  bundleForIssue,
  bundleLine,
  bundleOf,
  createBundle,
  isBundleId,
  listBundles,
  newBundleId,
  queueBuild,
  queueOf,
  readBundle,
  removeFromBundle,
  setBundleArchived,
  setBundleDraft,
  unqueueBuild,
  withoutBundleLine,
} from "../lib/bundle.mjs";

describe("bundle records", () => {
  /** @type {string} */
  let root;
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "zymase-bundle-"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("queues a build in the record, and an approval of a queued issue replaces its opts", () => {
    const { id } = createBundle(root);
    expect(readBundle(root, id)).not.toHaveProperty("queue");
    const first = { issue: 12, approved: "2026-12-12T10:00:00.000Z", opts: { budget: "5" } };
    expect(queueBuild(root, id, first)).toEqual(first);
    queueBuild(root, id, { issue: 13, approved: "2026-12-12T10:01:00.000Z", opts: {} });
    const again = queueBuild(root, id, {
      issue: 12,
      approved: "2026-12-12T11:00:00.000Z",
      opts: { budget: "9" },
    });
    expect(again).toEqual({ ...first, opts: { budget: "9" } });
    const bundle = /** @type {import("../lib/bundle.mjs").Bundle} */ (readBundle(root, id));
    expect(queueOf(bundle)).toEqual([
      { ...first, opts: { budget: "9" } },
      { issue: 13, approved: "2026-12-12T10:01:00.000Z", opts: {} },
    ]);
    expect(queueBuild(root, newBundleId(), first)).toBeNull();
  });

  it("writes a sibling's from when given, and no from key otherwise", () => {
    const sibling = createBundle(root, { idea: null, from: { description: "dead links" } });
    expect(readBundle(root, sibling.id)).toMatchObject({
      idea: null,
      from: { description: "dead links" },
    });
    const plain = createBundle(root, { idea: { issue: 12 } });
    expect(readBundle(root, plain.id)).not.toHaveProperty("from");
    expect(JSON.parse(readFileSync(bundleFile(root, plain.id), "utf8"))).not.toHaveProperty("from");
  });

  it("reads a record with no queue as an empty queue", () => {
    const bundle = createBundle(root);
    expect(queueOf(bundle)).toEqual([]);
    expect(unqueueBuild(root, bundle.id, 12)).toBe(false);
    expect(readBundle(root, bundle.id)).toEqual(bundle);
  });

  it("takes a build off the queue, and leaves a missing record missing", () => {
    const { id } = createBundle(root);
    queueBuild(root, id, { issue: 12, approved: "2026-12-12T10:00:00.000Z", opts: {} });
    queueBuild(root, id, { issue: 13, approved: "2026-12-12T10:01:00.000Z", opts: {} });
    expect(unqueueBuild(root, id, 12)).toBe(true);
    expect(unqueueBuild(root, id, 12)).toBe(false);
    const bundle = /** @type {import("../lib/bundle.mjs").Bundle} */ (readBundle(root, id));
    expect(queueOf(bundle).map((e) => e.issue)).toEqual([13]);
    const other = newBundleId();
    expect(unqueueBuild(root, other, 13)).toBe(false);
    expect(readBundle(root, other)).toBeNull();
  });

  it("takes a value out of a list, and leaves a missing record missing", () => {
    const { id } = createBundle(root);
    addToBundle(root, id, "packets", ".factory/packets/a.md");
    addToBundle(root, id, "packets", ".factory/packets/a-2.md");
    removeFromBundle(root, id, "packets", ".factory/packets/a-2.md");
    removeFromBundle(root, id, "packets", ".factory/packets/gone.md");
    expect(readBundle(root, id)?.packets).toEqual([".factory/packets/a.md"]);
    const other = newBundleId();
    removeFromBundle(root, other, "packets", "x");
    expect(readBundle(root, other)).toBeNull();
  });

  it("mints UUIDs, each its own", () => {
    const a = newBundleId();
    expect(isBundleId(a)).toBe(true);
    expect(newBundleId()).not.toBe(a);
  });

  it("creates a record with every list empty, and reads it back", () => {
    const bundle = createBundle(root, { idea: { file: ".factory/ideas/x.md" } });
    expect(isBundleId(bundle.id)).toBe(true);
    const file = bundleFile(root, bundle.id);
    expect(file).toBe(path.join(root, ".factory", "bundles", `${bundle.id}.json`));
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      id: bundle.id,
      created: bundle.created,
      idea: { file: ".factory/ideas/x.md" },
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
    });
    expect(readBundle(root, bundle.id)).toEqual(bundle);
    const given = newBundleId();
    expect(createBundle(root, { id: given, idea: { issue: 7 } }).id).toBe(given);
  });

  it("reads a missing or malformed record as null, and lists only those it can read", () => {
    expect(readBundle(root, newBundleId())).toBeNull();
    expect(readBundle(root, "../escape")).toBeNull();
    expect(() => bundleFile(root, "../escape")).toThrow();
    const good = createBundle(root, { idea: { description: "add a dark mode" } });
    const bad = newBundleId();
    writeFileSync(bundleFile(root, bad), "{ not json");
    expect(readBundle(root, bad)).toBeNull();
    expect(listBundles(root).map((b) => b.id)).toEqual([good.id]);
    expect(listBundles(mkdtempSync(path.join(tmpdir(), "zymase-bundle-none-")))).toEqual([]);
  });

  it("adds a value to a list once, creating the record when it is missing", () => {
    const id = newBundleId();
    addToBundle(root, id, "packets", ".factory/packets/x.md");
    addToBundle(root, id, "packets", ".factory/packets/x.md");
    addToBundle(root, id, "prs", 12);
    const bundle = readBundle(root, id);
    expect(bundle?.packets).toEqual([".factory/packets/x.md"]);
    expect(bundle?.prs).toEqual([12]);
    expect(bundle?.idea).toBeNull();
  });

  it("reads a record with no archived field as not archived", () => {
    const { id } = createBundle(root);
    const file = bundleFile(root, id);
    const { archived, ...old } = JSON.parse(readFileSync(file, "utf8"));
    expect(archived).toBeNull();
    writeFileSync(file, JSON.stringify(old));
    expect(readBundle(root, id)?.archived).toBeNull();
    writeFileSync(file, JSON.stringify({ ...old, archived: 3 }));
    expect(readBundle(root, id)?.archived).toBeNull();
  });

  it("reads a record with no draft field, or a malformed one, as no draft", () => {
    const { id } = createBundle(root);
    const file = bundleFile(root, id);
    const { draft, ...old } = JSON.parse(readFileSync(file, "utf8"));
    expect(draft).toBeNull();
    writeFileSync(file, JSON.stringify(old));
    expect(readBundle(root, id)?.draft).toBeNull();
    writeFileSync(file, JSON.stringify({ ...old, draft: { cost: "1", ms: 3 } }));
    expect(readBundle(root, id)?.draft).toBeNull();
  });

  it("sets a bundle's draft time and cost", () => {
    const { id } = createBundle(root, { idea: { issue: 4 } });
    expect(setBundleDraft(root, id, { cost: 1.25, ms: 240_000 })?.draft).toEqual({
      cost: 1.25,
      ms: 240_000,
    });
    expect(readBundle(root, id)?.draft).toEqual({ cost: 1.25, ms: 240_000 });
    expect(readBundle(root, id)?.idea).toEqual({ issue: 4 });
    expect(setBundleDraft(root, id, null)?.draft).toBeNull();
    expect(readBundle(root, id)?.draft).toBeNull();
    expect(setBundleDraft(root, newBundleId(), { cost: 1, ms: 1 })).toBeNull();
  });

  it("archives a bundle with the time, keeps the first time, and unarchives it", () => {
    const { id } = createBundle(root, { idea: { issue: 4 } });
    const archived = setBundleArchived(root, id, true);
    expect(typeof archived?.archived).toBe("string");
    expect(Number.isNaN(Date.parse(archived?.archived ?? ""))).toBe(false);
    expect(readBundle(root, id)?.archived).toBe(archived?.archived);
    const first = "2020-01-01T00:00:00.000Z";
    writeFileSync(
      bundleFile(root, id),
      JSON.stringify({ ...readBundle(root, id), archived: first }),
    );
    expect(setBundleArchived(root, id, true)?.archived).toBe(first);
    expect(readBundle(root, id)?.archived).toBe(first);
    expect(setBundleArchived(root, id, false)?.archived).toBeNull();
    expect(readBundle(root, id)?.archived).toBeNull();
    expect(readBundle(root, id)?.idea).toEqual({ issue: 4 });
    expect(setBundleArchived(root, newBundleId(), true)).toBeNull();
  });

  it("finds the bundle an issue belongs to", () => {
    mkdirSync(path.join(root, ".factory", "bundles"), { recursive: true });
    const fromIssue = createBundle(root, { idea: { issue: 5 } });
    const fromIdea = createBundle(root, { idea: { file: ".factory/ideas/y.md" } });
    addToBundle(root, fromIdea.id, "issues", 9);
    expect(bundleForIssue(root, 5)).toBe(fromIssue.id);
    expect(bundleForIssue(root, 9)).toBe(fromIdea.id);
    expect(bundleForIssue(root, 6)).toBeNull();
  });
});

describe("bundle lines", () => {
  const id = "0b9a3c1e-4f5d-4a6b-8c7d-9e0f1a2b3c4d";

  it("stamps and reads an ID", () => {
    expect(bundleLine(id)).toBe(`<!-- zymase-bundle ${id} -->`);
    expect(bundleOf(`add a dark mode\n\n${bundleLine(id)}\n`)).toBe(id);
    expect(bundleOf("add a dark mode\n")).toBeNull();
    expect(bundleOf("<!-- zymase-bundle not-an-id -->\n")).toBeNull();
  });

  it("strips the line, and the blank lines it leaves at the end", () => {
    expect(withoutBundleLine(`add a dark mode\n\n${bundleLine(id)}\n`)).toBe("add a dark mode\n");
    expect(withoutBundleLine("add a dark mode\n\n")).toBe("add a dark mode\n\n");
  });

  it("ignores a line inside a code fence", () => {
    const fenced = `an example:\n\n\`\`\`\n${bundleLine(id)}\n\`\`\`\n`;
    expect(bundleOf(fenced)).toBeNull();
    expect(withoutBundleLine(fenced)).toBe(fenced);
    const other = "1b9a3c1e-4f5d-4a6b-8c7d-9e0f1a2b3c4d";
    const both = `${fenced}\n${bundleLine(other)}\n`;
    expect(bundleOf(both)).toBe(other);
    expect(withoutBundleLine(both)).toBe(fenced);
  });
});
