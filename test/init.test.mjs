// @ts-check
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
  CONFIG_PATH,
  DEFAULT_CONFIG,
  issueTemplate,
  parseConfig,
  REQUIRED_SECTIONS,
  SECTION_ORDER,
  templateSections,
} from "../lib/factory.mjs";
import {
  IGNORE_LINES,
  ignoreLocalDirs,
  init,
  STARTER_CONFIG,
  TEMPLATE_PATH,
} from "../lib/init.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("the issue template", () => {
  it("is this repository's .github/ISSUE_TEMPLATE/factory.yml, byte for byte", () => {
    expect(issueTemplate()).toBe(readFileSync(path.join(repoRoot, TEMPLATE_PATH), "utf8"));
  });

  it("lists SECTION_ORDER, with exactly REQUIRED_SECTIONS required", () => {
    const fields = templateSections(issueTemplate());
    expect(fields.map((f) => f.label)).toEqual(SECTION_ORDER);
    expect(fields.filter((f) => f.required).map((f) => f.label)).toEqual(REQUIRED_SECTIONS);
  });

  it("reads no sections from a template with no textarea", () => {
    expect(templateSections("name: packet\n")).toEqual([]);
  });
});

describe("the starter config", () => {
  it("parses to the default config", () => {
    expect(parseConfig(STARTER_CONFIG)).toEqual({ ...DEFAULT_CONFIG });
  });
});

describe("init", () => {
  /** @type {string[]} */
  const made = [];
  afterAll(() => {
    for (const dir of made) rmSync(dir, { recursive: true, force: true });
  });
  const checkout = () => {
    const dir = mkdtempSync(path.join(tmpdir(), "zymase-init-unit-"));
    made.push(dir);
    return dir;
  };

  it("writes both files when they are missing", () => {
    const root = checkout();
    expect(init(root)).toEqual({
      wrote: [TEMPLATE_PATH, CONFIG_PATH],
      left: [],
      ignored: IGNORE_LINES,
    });
    expect(readFileSync(path.join(root, TEMPLATE_PATH), "utf8")).toBe(issueTemplate());
    expect(readFileSync(path.join(root, CONFIG_PATH), "utf8")).toBe(STARTER_CONFIG);
  });

  it("writes only the missing file, and every file with force", () => {
    const root = checkout();
    mkdirSync(path.join(root, ".factory"));
    writeFileSync(path.join(root, CONFIG_PATH), "{}\n");
    expect(init(root)).toEqual({
      wrote: [TEMPLATE_PATH],
      left: [CONFIG_PATH],
      ignored: IGNORE_LINES,
    });
    expect(readFileSync(path.join(root, CONFIG_PATH), "utf8")).toBe("{}\n");
    expect(init(root, { force: true })).toEqual({
      wrote: [TEMPLATE_PATH, CONFIG_PATH],
      left: [],
      ignored: [],
    });
    expect(readFileSync(path.join(root, CONFIG_PATH), "utf8")).toBe(STARTER_CONFIG);
  });

  it("adds only the lines .gitignore lacks, keeping its text", () => {
    const root = checkout();
    writeFileSync(path.join(root, ".gitignore"), "node_modules/\n.factory/*");
    expect(ignoreLocalDirs(root)).toEqual(["!.factory/config.json"]);
    expect(readFileSync(path.join(root, ".gitignore"), "utf8")).toBe(
      "node_modules/\n.factory/*\n# zymase's local files\n!.factory/config.json\n",
    );
    expect(ignoreLocalDirs(root)).toEqual([]);
    const rooted = checkout();
    writeFileSync(path.join(rooted, ".gitignore"), "/.factory/*\n");
    expect(ignoreLocalDirs(rooted)).toEqual(["!.factory/config.json"]);
  });

  it("adds nothing when .gitignore ignores all of .factory", () => {
    for (const text of [".factory/\n", "/.factory\n"]) {
      const root = checkout();
      writeFileSync(path.join(root, ".gitignore"), text);
      expect(ignoreLocalDirs(root)).toEqual([]);
      expect(readFileSync(path.join(root, ".gitignore"), "utf8")).toBe(text);
    }
  });

  it("adds both lines alongside a per-directory list, keeping its text", () => {
    const root = checkout();
    writeFileSync(path.join(root, ".gitignore"), ".factory/packets/\n.factory/ideas/\n");
    expect(ignoreLocalDirs(root)).toEqual(IGNORE_LINES);
    expect(readFileSync(path.join(root, ".gitignore"), "utf8")).toBe(
      ".factory/packets/\n.factory/ideas/\n# zymase's local files\n.factory/*\n!.factory/config.json\n",
    );
    expect(ignoreLocalDirs(root)).toEqual([]);
  });
});

describe("this repository's .gitignore", () => {
  it("ignores .factory/ except config.json, with no per-directory lines", () => {
    const lines = readFileSync(path.join(repoRoot, ".gitignore"), "utf8")
      .split("\n")
      .map((l) => l.trim());
    const all = lines.indexOf(".factory/*");
    expect(all).toBeGreaterThanOrEqual(0);
    expect(lines.indexOf("!.factory/config.json")).toBeGreaterThan(all);
    expect(lines.filter((l) => /^\/?\.factory\/[^*]+\/$/.test(l))).toEqual([]);
  });
});
