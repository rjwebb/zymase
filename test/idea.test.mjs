// @ts-check
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { bundleOf, setBundleArchived } from "../lib/bundle.mjs";
import { queryLog } from "../lib/log.mjs";
import { listIdeas, renderDraft, writeIdea } from "../lib/packet.mjs";
import { packetCommand } from "../lib/packet-command.mjs";

/** The open issues the fake gh lists: #1 is drafted here, #2 is labelled factory, #3 is an idea. */
const ISSUES = [
  { number: 1, title: "Drafted here", labels: [], url: "https://github.com/o/r/issues/1" },
  {
    number: 2,
    title: "Posted from elsewhere",
    labels: [{ name: "factory" }],
    url: "https://github.com/o/r/issues/2",
  },
  {
    number: 3,
    title: "Someone else's idea",
    labels: [{ name: "bug" }],
    url: "https://github.com/o/r/issues/3",
  },
];

/** An I/O object that records what a command prints and asks nothing. */
const recordingIo = () => {
  /** @type {string[]} */
  const out = [];
  /** @type {string[]} */
  const err = [];
  return {
    out,
    err,
    io: {
      out: (/** @type {string} */ t) => void out.push(t),
      err: (/** @type {string} */ t) => void err.push(t),
      ask: async () => [],
      confirm: async () => false,
      interactive: false,
      onEvent: () => {},
    },
  };
};

describe("zymase idea", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "zymase-idea-"));
  const bin = path.join(dir, "bin");
  const checkout = path.join(dir, "checkout");
  const calls = path.join(dir, "gh-calls");
  const cwd = process.cwd();
  const PATH = process.env.PATH;

  /** Puts a fake gh first on PATH; it answers `repo view` and `issue list`, or fails. */
  const fakeGh = (/** @type {boolean} */ works) => {
    writeFileSync(path.join(dir, "issues.json"), JSON.stringify(ISSUES));
    writeFileSync(
      path.join(bin, "gh"),
      works
        ? `#!/bin/sh
echo "$@" >> '${calls}'
case "$1 $2" in
  "repo view") echo '{"nameWithOwner":"o/r"}' ;;
  "issue list") cat '${path.join(dir, "issues.json")}' ;;
  *) exit 1 ;;
esac
`
        : `#!/bin/sh\necho "$@" >> '${calls}'\necho "gh: not logged in" >&2\nexit 1\n`,
    );
    chmodSync(path.join(bin, "gh"), 0o755);
  };
  const ghCalls = () => (existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : []);

  /** @param {string} target @param {{ force?: boolean }} [opts] */
  const idea = async (target, opts = {}) => {
    const r = recordingIo();
    const code = await packetCommand({ command: "idea", target, comment: "", opts }, r.io);
    return { code, out: r.out.join("\n"), err: r.err.join("\n") };
  };

  beforeAll(() => {
    mkdirSync(bin, { recursive: true });
    mkdirSync(path.join(checkout, ".git"), { recursive: true });
    writeFileSync(
      path.join(checkout, "package.json"),
      JSON.stringify({ name: "t", packageManager: "pnpm@10.16.1" }),
    );
    writeFileSync(path.join(checkout, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    const packets = path.join(checkout, ".factory", "packets");
    mkdirSync(packets, { recursive: true });
    writeFileSync(
      path.join(packets, "1.md"),
      renderDraft({ title: "Drafted here", sections: {}, issue: 1 }),
    );
  });
  beforeEach(() => {
    process.env.PATH = `${bin}${path.delimiter}${PATH}`;
    process.chdir(checkout);
    rmSync(calls, { force: true });
  });
  afterEach(() => {
    process.env.PATH = PATH;
    process.chdir(cwd);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("writes an idea to .factory/ideas/<key>.md without calling gh", async () => {
    fakeGh(true);
    const r = await idea("Add a dark mode!");
    expect(r.code).toBe(0);
    const file = path.join(checkout, ".factory", "ideas", "add-a-dark-mode.md");
    const id = bundleOf(readFileSync(file, "utf8"));
    expect(readFileSync(file, "utf8")).toBe(`Add a dark mode!\n\n<!-- zymase-bundle ${id} -->\n`);
    expect(r.out).toContain(`bundle: ${id}`);
    expect(r.out).toContain(path.join(".factory", "ideas", "add-a-dark-mode.md"));
    expect(r.out).toContain("zymase draft .factory/ideas/add-a-dark-mode.md");
    expect(ghCalls()).toEqual([]);
    expect(
      queryLog(checkout, { bundle: id ?? "" })
        .filter((e) => e.via !== "import")
        .map((e) => [e.action, e.via, e.job, e.details]),
    ).toEqual([["idea", "cli", null, { file: ".factory/ideas/add-a-dark-mode.md" }]]);
  });

  it("exits 1 for an idea that exists, unless --force is given", async () => {
    fakeGh(true);
    const file = path.join(checkout, ".factory", "ideas", "add-a-dark-mode.md");
    const before = readFileSync(file, "utf8");
    const id = bundleOf(before);
    const again = await idea("add a dark mode");
    expect(again.code).toBe(1);
    expect(again.err).toContain("--force");
    expect(readFileSync(file, "utf8")).toBe(before);
    const forced = await idea("add a dark mode", { force: true });
    expect(forced.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe(`add a dark mode\n\n<!-- zymase-bundle ${id} -->\n`);
  });

  it("lists the local ideas with their stage, then only the issues with no draft", async () => {
    fakeGh(true);
    await idea("export the runs as CSV");
    await idea("show the cost per run");
    const packets = path.join(checkout, ".factory", "packets");
    writeFileSync(
      path.join(packets, "export-the-runs-as-csv.md"),
      renderDraft({ title: "Export", sections: {} }),
    );
    writeFileSync(
      path.join(packets, "show-the-cost-per-run.md"),
      renderDraft({ title: "Cost", sections: {}, issue: 42 }),
    );
    const r = await idea("");
    expect(r.code).toBe(0);
    const lines = r.out.split("\n");
    const at = (/** @type {string} */ text) => lines.findIndex((l) => l.includes(text));
    expect(lines[at("add-a-dark-mode")]).toMatch(/\bidea\b/);
    expect(lines[at("add-a-dark-mode")]).toContain("add a dark mode");
    expect(lines[at("export-the-runs-as-csv")]).toMatch(/\bdraft\b/);
    expect(lines[at("show-the-cost-per-run")]).toContain("posted #42");
    expect(r.out).toContain("#3");
    expect(r.out).toContain("Someone else's idea");
    expect(r.out).toContain("zymase draft 3");
    expect(r.out).not.toContain("Drafted here");
    expect(r.out).not.toContain("Posted from elsewhere");
    expect(at("Someone else's idea")).toBeGreaterThan(at("show-the-cost-per-run"));
    expect(ghCalls()).toContainEqual(
      "issue list -R o/r --state open --json number,title,labels,url,createdAt,updatedAt --limit 200",
    );
  });

  it("leaves out a local idea whose bundle is archived, and lists it again once unarchived", async () => {
    fakeGh(true);
    const kept = writeIdea(checkout, "keep this one");
    const dropped = writeIdea(checkout, "drop this one");
    setBundleArchived(checkout, /** @type {string} */ (dropped.bundle), true);
    const r = await idea("");
    expect(r.code).toBe(0);
    expect(r.out).toContain("keep-this-one");
    expect(r.out).not.toContain("drop-this-one");
    const keys = listIdeas(checkout, []).local.map((i) => i.key);
    expect(keys).toContain("keep-this-one");
    expect(keys).toContain("drop-this-one");
    setBundleArchived(checkout, /** @type {string} */ (dropped.bundle), false);
    const again = await idea("");
    expect(again.out).toContain("keep-this-one");
    expect(again.out).toContain("drop-this-one");
    expect(kept.bundle).toBeTruthy();
  });

  it("still lists the local ideas, and exits 0, when gh fails", async () => {
    fakeGh(false);
    const r = await idea("");
    expect(r.code).toBe(0);
    expect(r.out).toContain("add-a-dark-mode");
    expect(r.out).not.toContain("Someone else's idea");
    expect(r.err).toMatch(/gh/);
  });
});

describe("writeIdea", () => {
  const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;
  /** @type {string} */
  let root;
  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "zymase-write-idea-"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("ends the idea with its bundle line, and writes the bundle record naming the idea", () => {
    const { file, written, bundle } = writeIdea(root, "add a dark mode");
    expect(written).toBe(true);
    const text = readFileSync(file, "utf8");
    const last = text.trimEnd().split("\n").at(-1) ?? "";
    const id = last.match(new RegExp(`^<!-- zymase-bundle (${UUID.source}) -->$`))?.[1];
    expect(id).toBeTruthy();
    expect(bundle).toBe(id);
    const record = JSON.parse(
      readFileSync(path.join(root, ".factory", "bundles", `${id}.json`), "utf8"),
    );
    expect(record).toMatchObject({
      id,
      idea: { file: path.join(".factory", "ideas", "add-a-dark-mode.md") },
      packets: [],
      prs: [],
    });
    expect(typeof record.created).toBe("string");
  });

  it("lists the idea's first line as its title, with its bundle", () => {
    const { bundle } = writeIdea(root, "add a dark mode\n\nso it is easy on the eyes");
    const { local } = listIdeas(root, []);
    expect(local).toHaveLength(1);
    expect(local[0]).toMatchObject({ title: "add a dark mode", bundle });
  });

  it("keeps the bundle ID when --force writes over an idea that has one", () => {
    const first = writeIdea(root, "add a dark mode");
    const forced = writeIdea(root, "add a DARK mode", true);
    expect(forced.written).toBe(true);
    expect(forced.bundle).toBe(first.bundle);
    expect(readFileSync(forced.file, "utf8")).toBe(
      `add a DARK mode\n\n<!-- zymase-bundle ${first.bundle} -->\n`,
    );
    expect(readdirSync(path.join(root, ".factory", "bundles"))).toEqual([`${first.bundle}.json`]);
  });
});
