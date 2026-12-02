// @ts-check
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { renderDraft } from "../lib/packet.mjs";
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
    expect(readFileSync(file, "utf8")).toBe("Add a dark mode!\n");
    expect(r.out).toContain(path.join(".factory", "ideas", "add-a-dark-mode.md"));
    expect(r.out).toContain("zymase draft .factory/ideas/add-a-dark-mode.md");
    expect(ghCalls()).toEqual([]);
  });

  it("exits 1 for an idea that exists, unless --force is given", async () => {
    fakeGh(true);
    const file = path.join(checkout, ".factory", "ideas", "add-a-dark-mode.md");
    const again = await idea("add a dark mode");
    expect(again.code).toBe(1);
    expect(again.err).toContain("--force");
    expect(readFileSync(file, "utf8")).toBe("Add a dark mode!\n");
    const forced = await idea("add a dark mode", { force: true });
    expect(forced.code).toBe(0);
    expect(readFileSync(file, "utf8")).toBe("add a dark mode\n");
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
      "issue list -R o/r --state open --json number,title,labels,url --limit 200",
    );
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
