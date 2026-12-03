// @ts-check
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { localBundle } from "../lib/build.mjs";

describe("localBundle", () => {
  const id = "1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d";
  /** @type {string} */
  let root;
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "zymase-local-bundle-"));
    mkdirSync(path.join(root, ".git"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("gives the bundle ID in the marker of the issue's draft", () => {
    const packets = path.join(root, ".factory", "packets");
    mkdirSync(packets, { recursive: true });
    writeFileSync(
      path.join(packets, "dead-links.md"),
      `<!-- factory-packet bundle=${id} issue=12 -->\n# Dead links show a raw code\n\n## What happens\n\nIt breaks.\n`,
    );
    expect(localBundle(root, 12)).toBe(id);
  });

  it("gives null for an issue with no draft and no bundle record", () => {
    expect(localBundle(root, 12)).toBeNull();
  });
});
