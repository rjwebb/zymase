// @ts-check
import { spawnSync } from "node:child_process";
import {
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
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { issueTemplate } from "../lib/factory.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("the zymase command", () => {
  const script = path.join(repoRoot, "bin", "zymase.mjs");
  const watched = [
    path.join(repoRoot, ".factory", "packets"),
    path.join(repoRoot, ".factory", "runs"),
    path.join(repoRoot, ".claude", "worktrees"),
  ];
  const listing = (dir) => (existsSync(dir) ? readdirSync(dir).sort() : []);
  /**
   * Runs the CLI with an empty PATH, so a version that goes on to call gh or
   * claude fails fast, and checks it left no new file under the watched directories.
   */
  const cli = (...args) => {
    const before = watched.map(listing);
    const r = spawnSync(process.execPath, [script, ...args], {
      encoding: "utf8",
      env: { PATH: "" },
      timeout: 10_000,
    });
    expect(watched.map(listing)).toEqual(before);
    return r;
  };

  it.each([["--help"], ["-h"]])("lists every subcommand for %s", (flag) => {
    const r = cli(flag);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Usage: zymase");
    for (const sub of ["draft", "revise", "check", "post", "build", "unsplit"])
      expect(r.stdout).toMatch(new RegExp(`^ +${sub}\\b.*\\S {2,}\\S`, "m"));
  });

  it("documents unsplit's --dry-run in its help", () => {
    const r = cli("unsplit", "--help");
    expect(r.status).toBe(0);
    for (const text of ["--dry-run", "nothing written"]) expect(r.stdout).toContain(text);
  });

  it.each([[[]], [["factory", "12"]], [["packet", "draft", "12"]]])(
    "rejects %j with exit 2 and the usage hint on stderr",
    (args) => {
      const r = cli(...args);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("(run with --help for usage)");
      expect(r.stdout).toBe("");
    },
  );

  it("lists build's options", () => {
    const r = cli("build", "--help");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Usage: zymase build");
    for (const o of ["--post", "--force", "--budget", "--repairs"]) expect(r.stdout).toContain(o);
    expect(r.stdout).not.toContain("--stack-on");
  });

  it("rejects build 123 --stack-on x with exit 2, as an unknown option", () => {
    const r = cli("build", "123", "--stack-on", "x");
    expect(r.status).toBe(2);
    expect(r.stdout).toBe("");
  });

  it.each([["build"], ["draft"], ["revise"]])("lists %s's --effort", (sub) => {
    const r = cli(sub, "--help");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("--effort");
  });

  it.each([[["build", "1"]], [["draft", "12"]], [["revise", "12", "a comment"]]])(
    "rejects %j --effort huge with exit 2",
    (args) => {
      const r = cli(...args, "--effort", "huge");
      expect(r.status).toBe(2);
      expect(r.stdout).toBe("");
    },
  );

  it("lists the ui subcommand", () => {
    const r = cli("--help");
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^ +ui\b.*\S {2,}\S/m);
  });

  it("lists the idea subcommand", () => {
    const r = cli("--help");
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^ +idea\b.*\S {2,}\S/m);
  });

  it("lists the brainstorm subcommand and its options", () => {
    const r = cli("--help");
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^ +brainstorm\b.*\S {2,}\S/m);
    const sub = cli("brainstorm", "--help");
    expect(sub.status).toBe(0);
    expect(sub.stdout).toContain("Usage: zymase brainstorm");
    for (const o of ["--model", "--effort", "--budget", "--no-ask"])
      expect(sub.stdout).toContain(o);
    expect(sub.stdout).toContain("session log");
  });

  it("lists the init subcommand and its --force", () => {
    const r = cli("--help");
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^ +init\b.*\S {2,}\S/m);
    const sub = cli("init", "--help");
    expect(sub.status).toBe(0);
    expect(sub.stdout).toContain("Usage: zymase init");
    expect(sub.stdout).toContain("--force");
  });

  it("lists idea's options", () => {
    const r = cli("idea", "--help");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Usage: zymase idea");
    expect(r.stdout).toContain("--force");
  });

  it("lists ui's options", () => {
    const r = cli("ui", "--help");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("Usage: zymase ui");
    expect(r.stdout).toContain("--port");
    expect(r.stdout).toContain("--allow-host");
  });

  it("rejects a ui port that is not a number with exit 2", () => {
    const r = cli("ui", "--port", "lots");
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("(run with --help for usage)");
  });

  it("rejects a ui --allow-host that is not a bare hostname with exit 2", () => {
    const r = cli("ui", "--allow-host", "https://mac.tailnet.ts.net");
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("(run with --help for usage)");
  });

  it("is the package's only binary", () => {
    const pkg = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8"));
    expect(pkg.bin).toEqual({ zymase: "bin/zymase.mjs" });
  });
});

describe("the bundle ID on drafts", () => {
  const script = path.join(repoRoot, "bin", "zymase.mjs");
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  /** @type {string[]} */
  const made = [];
  afterAll(() => {
    for (const dir of made) rmSync(dir, { recursive: true, force: true });
  });

  const sections = {
    "What happens": "Opening `/x` shows a raw code.",
    Why: "`lib/x.mjs` passes the code through; README.md, X.",
    "Suggested fix": "Map the code to a sentence.",
    Scope: "`lib/x.mjs`",
    "Non-goals": "The rest of the flow.",
    Reproduction: "`pnpm exec vitest run test/x.test.mjs` fails.",
    Validation: "`pnpm run test` passes.",
    "No-op rules": "Stop if the page already shows a sentence.",
    "Found by": "A test.",
  };

  /**
   * A checkout in a temporary directory, with stand-ins for `claude` (which
   * answers with the packets `answer` was last given) and `gh` (which opens
   * issues from #101 up and keeps each body it is sent).
   */
  function checkout() {
    const dir = mkdtempSync(path.join(tmpdir(), "zymase-bundle-"));
    made.push(dir);
    const root = path.join(dir, "repo");
    const bin = path.join(dir, "bin");
    mkdirSync(path.join(root, ".git"), { recursive: true });
    mkdirSync(path.join(root, ".github", "ISSUE_TEMPLATE"), { recursive: true });
    mkdirSync(bin);
    writeFileSync(path.join(root, "package.json"), '{"packageManager":"pnpm@9.0.0"}\n');
    writeFileSync(path.join(root, ".github", "ISSUE_TEMPLATE", "factory.yml"), "name: packet\n");
    writeFileSync(
      path.join(bin, "claude"),
      `#!/bin/sh\ncat "${path.join(dir, "answer.jsonl")}"\n`,
      { mode: 0o755 },
    );
    writeFileSync(
      path.join(bin, "gh"),
      [
        "#!/bin/sh",
        `d="${dir}"`,
        `if [ "$1" = repo ]; then echo '{"nameWithOwner":"o/r"}'; exit 0; fi`,
        `if [ "$1" = issue ]; then`,
        `  op="$2"`,
        `  while [ $# -gt 0 ]; do if [ "$1" = --body-file ]; then cat "$2" >> "$d/bodies"; echo "=====" >> "$d/bodies"; fi; shift; done`,
        `  if [ "$op" = create ]; then n=$(( $(cat "$d/n" 2>/dev/null || echo 100) + 1 )); echo $n > "$d/n"; echo "https://github.com/o/r/issues/$n"; fi`,
        "fi",
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    /** @param {{ title: string }[]} packets */
    const answer = (packets) =>
      writeFileSync(
        path.join(dir, "answer.jsonl"),
        `${JSON.stringify({
          type: "result",
          subtype: "success",
          session_id: "s1",
          total_cost_usd: 0,
          structured_output: {
            packets: packets.map((p) => ({ ...p, sections, reproduced: "fails" })),
            questions: [],
          },
        })}\n`,
      );
    const run = (...args) =>
      spawnSync(process.execPath, [script, ...args], {
        cwd: root,
        encoding: "utf8",
        env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir },
        timeout: 20_000,
      });
    const read = (file) => readFileSync(path.join(root, file), "utf8");
    const marker = (file) => read(file).split("\n")[0];
    const bundleOfDraft = (file) => /bundle=(\S+)/.exec(marker(file))?.[1];
    const record = (id) => JSON.parse(read(`.factory/bundles/${id}.json`));
    const bodies = () => {
      const file = path.join(dir, "bodies");
      return existsSync(file) ? readFileSync(file, "utf8") : "";
    };
    /** @param {string} idea */
    const answerIdea = (idea) =>
      writeFileSync(
        path.join(dir, "answer.jsonl"),
        `${JSON.stringify({
          type: "result",
          subtype: "success",
          session_id: "s1",
          total_cost_usd: 0,
          structured_output: { idea, questions: [] },
        })}\n`,
      );
    return { root, answer, answerIdea, run, read, bundleOfDraft, record, bodies };
  }

  it("brainstorms an idea file, writing the idea over its text and keeping its bundle line", () => {
    const c = checkout();
    const idea = c.run("idea", "add a dark mode");
    expect(idea.status, idea.stderr).toBe(0);
    const id = /bundle: (\S+)/.exec(idea.stdout)?.[1];
    c.answerIdea("## Problem\n\nThe screen is too bright at night.");
    const r = c.run("brainstorm", ".factory/ideas/add-a-dark-mode.md", "--no-ask");
    expect(r.status, r.stderr).toBe(0);
    expect(c.read(".factory/ideas/add-a-dark-mode.md")).toBe(
      `## Problem\n\nThe screen is too bright at night.\n\n<!-- zymase-bundle ${id} -->\n`,
    );
    expect(r.stdout).toContain("zymase draft .factory/ideas/add-a-dark-mode.md");
  });

  it("brainstorms a description, writing a new idea file first", () => {
    const c = checkout();
    c.answerIdea("## Problem\n\nBuilds are slow.");
    const r = c.run("brainstorm", "slow builds", "--no-ask");
    expect(r.status, r.stderr).toBe(0);
    const text = c.read(".factory/ideas/slow-builds.md");
    expect(text).toMatch(/^## Problem\n\nBuilds are slow\.\n\n<!-- zymase-bundle \S+ -->\n$/);
    expect(r.stdout).toContain("zymase draft .factory/ideas/slow-builds.md");
  });

  it("exits 1 for a missing idea file", () => {
    const c = checkout();
    const r = c.run("brainstorm", ".factory/ideas/missing.md", "--no-ask");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("missing.md");
  });

  it("gives each packet its own ID, and records each one's draft and log", () => {
    const c = checkout();
    c.answer([{ title: "One" }, { title: "Two" }]);
    const r = c.run("draft", "dead links show a raw code", "--no-ask");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("the session drafted 2 packets, each its own bundle");
    const key = "dead-links-show-a-raw-code";
    const id = c.bundleOfDraft(`.factory/packets/${key}.md`);
    const second = c.bundleOfDraft(`.factory/packets/${key}-2.md`);
    expect(id).toMatch(UUID);
    expect(second).toMatch(UUID);
    expect(second).not.toBe(id);
    expect(c.read(`.factory/packets/${key}-2.md`)).not.toContain("part=");
    const record = c.record(id);
    expect(record.idea).toEqual({ description: "dead links show a raw code" });
    expect(record).not.toHaveProperty("from");
    expect(record.packets).toEqual([`.factory/packets/${key}.md`]);
    expect(record.logs).toEqual([`.factory/packets/${key}.jsonl`]);
    const other = c.record(second);
    expect(other.idea).toBeNull();
    expect(other.from).toEqual({ description: "dead links show a raw code" });
    expect(other.packets).toEqual([`.factory/packets/${key}-2.md`]);
    expect(other.logs).toEqual([`.factory/packets/${key}-2.jsonl`]);
    const log = c.read(`.factory/packets/${key}.jsonl`).split("\n");
    expect(JSON.parse(log[0])).toEqual({ type: "zymase_bundle", bundle: id });
    const copy = c.read(`.factory/packets/${key}-2.jsonl`).split("\n");
    expect(JSON.parse(copy[0])).toEqual({ type: "zymase_bundle", bundle: second });
  });

  it("uses the idea file's ID when drafting from it", () => {
    const c = checkout();
    const idea = c.run("idea", "add a dark mode");
    expect(idea.status, idea.stderr).toBe(0);
    const id = /bundle: (\S+)/.exec(idea.stdout)?.[1];
    expect(id).toMatch(UUID);
    c.answer([{ title: "Dark mode" }]);
    const r = c.run("draft", ".factory/ideas/add-a-dark-mode.md", "--no-ask");
    expect(r.status, r.stderr).toBe(0);
    expect(c.bundleOfDraft(".factory/packets/add-a-dark-mode.md")).toBe(id);
    expect(c.record(id)).toMatchObject({
      idea: { file: ".factory/ideas/add-a-dark-mode.md" },
      packets: [".factory/packets/add-a-dark-mode.md"],
    });
  });

  it("keeps the ID when drafting again with --force, writing the log's stamp once", () => {
    const c = checkout();
    c.answer([{ title: "One" }]);
    expect(c.run("draft", "a thing", "--no-ask").status).toBe(0);
    const id = c.bundleOfDraft(".factory/packets/a-thing.md");
    c.answer([{ title: "One again" }, { title: "Two" }]);
    const r = c.run("draft", "a thing", "--force", "--no-ask");
    expect(r.status, r.stderr).toBe(0);
    expect(c.bundleOfDraft(".factory/packets/a-thing.md")).toBe(id);
    const second = c.bundleOfDraft(".factory/packets/a-thing-2.md");
    expect(second).toMatch(UUID);
    expect(second).not.toBe(id);
    const stamps = c
      .read(".factory/packets/a-thing.jsonl")
      .split("\n")
      .filter((line) => line.includes("zymase_bundle"));
    expect(stamps).toHaveLength(1);
    expect(readdirSync(path.join(c.root, ".factory", "bundles")).sort()).toEqual(
      [`${id}.json`, `${second}.json`].sort(),
    );
  });

  it("posts the body with no bundle ID, and records the issues", () => {
    const c = checkout();
    c.answer([{ title: "One" }, { title: "Two" }]);
    expect(c.run("draft", "two changes", "--no-ask").status).toBe(0);
    const id = c.bundleOfDraft(".factory/packets/two-changes.md");
    const r = c.run("post", ".factory/packets/two-changes.md", "--yes");
    expect(r.status, r.stderr).toBe(0);
    expect(c.bodies()).toContain("## What happens");
    expect(c.bodies()).not.toContain(id);
    expect(c.bodies()).not.toMatch(/bundle/i);
    expect(c.record(id).issues).toEqual([101]);
    const second = c.bundleOfDraft(".factory/packets/two-changes-2.md");
    const again = c.run("post", ".factory/packets/two-changes-2.md");
    expect(again.status, again.stderr).toBe(0);
    expect(c.record(second).issues).toEqual([102]);
    expect(c.read(".factory/packets/two-changes-2.md").split("\n")[0]).toBe(
      `<!-- factory-packet bundle=${second} issue=102 -->`,
    );
  });

  it("gives a draft with no ID one when it is posted", () => {
    const c = checkout();
    mkdirSync(path.join(c.root, ".factory", "packets"), { recursive: true });
    const old = [
      "<!-- factory-packet -->",
      "# Old",
      "",
      ...Object.entries(sections).flatMap(([name, text]) => [`## ${name}`, "", text, ""]),
    ].join("\n");
    writeFileSync(path.join(c.root, ".factory", "packets", "old.md"), old);
    const r = c.run("post", ".factory/packets/old.md");
    expect(r.status, r.stderr).toBe(0);
    const id = c.bundleOfDraft(".factory/packets/old.md");
    expect(id).toMatch(UUID);
    expect(c.read(".factory/packets/old.md").split("\n")[0]).toBe(
      `<!-- factory-packet bundle=${id} issue=101 -->`,
    );
    expect(c.record(id)).toMatchObject({ packets: [".factory/packets/old.md"], issues: [101] });
    expect(c.bodies()).not.toContain(id);
  });
});

describe("zymase archive and unarchive", () => {
  const script = path.join(repoRoot, "bin", "zymase.mjs");
  /** @type {string[]} */
  const made = [];
  afterAll(() => {
    for (const dir of made) rmSync(dir, { recursive: true, force: true });
  });

  /**
   * A checkout in a temporary directory with a bundle that grew from issue #12
   * and holds issue #13, and a stand-in `gh` that records each call.
   */
  function checkout() {
    const dir = mkdtempSync(path.join(tmpdir(), "zymase-archive-"));
    made.push(dir);
    const root = path.join(dir, "repo");
    const bin = path.join(dir, "bin");
    mkdirSync(path.join(root, ".git"), { recursive: true });
    mkdirSync(path.join(root, ".factory", "bundles"), { recursive: true });
    mkdirSync(bin);
    writeFileSync(path.join(root, "package.json"), '{"packageManager":"pnpm@9.0.0"}\n');
    const id = "2b3c4d5e-6f7a-4b2c-9d3e-4f5a6b7c8d9e";
    const record = path.join(root, ".factory", "bundles", `${id}.json`);
    writeFileSync(
      record,
      JSON.stringify({
        id,
        created: "2026-01-01T00:00:00.000Z",
        idea: { issue: 12 },
        issues: [13],
      }),
    );
    const calls = path.join(dir, "calls");
    writeFileSync(
      path.join(bin, "gh"),
      [
        "#!/bin/sh",
        `echo "$@" >> "${calls}"`,
        `if [ "$1" = repo ]; then echo '{"nameWithOwner":"o/r"}'; exit 0; fi`,
        `if [ "$1" = issue ] && [ "$2" = close ]; then exit 0; fi`,
        "exit 1",
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    const run = (...args) =>
      spawnSync(process.execPath, [script, ...args], {
        cwd: root,
        encoding: "utf8",
        env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir },
        timeout: 20_000,
      });
    const read = () => JSON.parse(readFileSync(record, "utf8"));
    const ghCalls = () => (existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : []);
    return { id, run, read, ghCalls, calls };
  }

  it("archives a bundle by ID and closes its issues as not planned", () => {
    const c = checkout();
    const r = c.run("archive", c.id);
    expect(r.status, r.stderr).toBe(0);
    expect(typeof c.read().archived).toBe("string");
    expect(r.stdout).toContain(`archived bundle ${c.id}`);
    expect(r.stdout).toContain("closed #12 (not planned)");
    expect(r.stdout).toContain("closed #13 (not planned)");
    expect(c.ghCalls()).toContain("issue close 12 -R o/r --reason not planned");
    expect(c.ghCalls()).toContain("issue close 13 -R o/r --reason not planned");
    expect(c.ghCalls().some((l) => l.startsWith("pr "))).toBe(false);
  });

  it("archives a bundle by issue number", () => {
    const c = checkout();
    const r = c.run("archive", "#13");
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(`archived bundle ${c.id}`);
    expect(typeof c.read().archived).toBe("string");
  });

  it("unarchives a bundle without calling gh", () => {
    const c = checkout();
    expect(c.run("archive", c.id).status).toBe(0);
    rmSync(c.calls);
    const r = c.run("unarchive", c.id);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(`unarchived bundle ${c.id}`);
    expect(c.read().archived).toBeNull();
    expect(c.ghCalls()).toEqual([]);
  });

  it("exits 1 for a bundle that has no record", () => {
    const c = checkout();
    const other = "3c4d5e6f-7a8b-4c3d-8e4f-5a6b7c8d9e0f";
    for (const sub of ["archive", "unarchive"]) {
      const r = c.run(sub, other);
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("no bundle");
    }
    const r = c.run("unarchive", "99");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("no bundle");
    expect(c.ghCalls()).toEqual([]);
  });

  it("rejects a target that is neither a bundle ID nor an issue number with exit 2", () => {
    const c = checkout();
    const r = c.run("archive", "not-a-target");
    expect(r.status).toBe(2);
    expect(c.ghCalls()).toEqual([]);
  });
});

describe("zymase init", () => {
  const script = path.join(repoRoot, "bin", "zymase.mjs");
  const TEMPLATE = ".github/ISSUE_TEMPLATE/factory.yml";
  const CONFIG = ".factory/config.json";
  /** @type {string[]} */
  const made = [];
  afterAll(() => {
    for (const dir of made) rmSync(dir, { recursive: true, force: true });
  });
  /** @param {string} cwd @param {string[]} args */
  const init = (cwd, ...args) =>
    spawnSync(process.execPath, [script, "init", ...args], {
      cwd,
      encoding: "utf8",
      env: { PATH: "" },
      timeout: 10_000,
    });
  /** An empty checkout in a temporary directory; init runs in it with an empty PATH. */
  const checkout = () => {
    const root = mkdtempSync(path.join(tmpdir(), "zymase-init-"));
    made.push(root);
    mkdirSync(path.join(root, ".git"));
    /** @param {string[]} args */
    const run = (...args) => init(root, ...args);
    const read = (/** @type {string} */ file) => readFileSync(path.join(root, file), "utf8");
    return { root, run, read };
  };

  it("writes the issue template and a starter config into an empty checkout", () => {
    const c = checkout();
    const r = c.run();
    expect(r.status, r.stderr).toBe(0);
    expect(c.read(TEMPLATE)).toBe(readFileSync(path.join(repoRoot, TEMPLATE), "utf8"));
    expect(JSON.parse(c.read(CONFIG))).toEqual({
      escalate: [],
      denyRead: [],
      checks: [],
      skipCommands: [],
      operatorSteps: null,
      rules: null,
    });
    expect(r.stdout).toBe(
      `wrote ${TEMPLATE}\nwrote ${CONFIG}\n` +
        "added .factory/*, !.factory/config.json to .gitignore\n",
    );
    expect(c.read(".gitignore")).toBe(
      "# zymase's local files\n.factory/*\n!.factory/config.json\n",
    );
  });

  it("leaves files that exist without --force, and rewrites them with it", () => {
    const c = checkout();
    expect(c.run().status).toBe(0);
    const edited = '{ "checks": [] }\n';
    writeFileSync(path.join(c.root, CONFIG), edited);
    const template = c.read(TEMPLATE);
    const again = c.run();
    expect(again.status, again.stderr).toBe(0);
    expect(c.read(CONFIG)).toBe(edited);
    expect(c.read(TEMPLATE)).toBe(template);
    expect(again.stdout).toBe(
      `left ${TEMPLATE}: it exists; --force overwrites it\n` +
        `left ${CONFIG}: it exists; --force overwrites it\n` +
        "left .gitignore: it ignores zymase's local files\n",
    );
    const forced = c.run("--force");
    expect(forced.status, forced.stderr).toBe(0);
    expect(c.read(CONFIG)).not.toBe(edited);
    expect(JSON.parse(c.read(CONFIG)).rules).toBeNull();
    expect(forced.stdout).toBe(
      `wrote ${TEMPLATE}\nwrote ${CONFIG}\nleft .gitignore: it ignores zymase's local files\n`,
    );
  });

  it("exits 1 outside a checkout and writes nothing", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "zymase-init-none-"));
    made.push(dir);
    const r = init(dir);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("not in a git checkout");
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe("zymase doctor", () => {
  const script = path.join(repoRoot, "bin", "zymase.mjs");
  /** @type {string[]} */
  const made = [];
  afterAll(() => {
    for (const dir of made) rmSync(dir, { recursive: true, force: true });
  });

  it("exits 1 with a ✗ line naming a missing typecheck script", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "zymase-doctor-cli-"));
    made.push(dir);
    const root = path.join(dir, "repo");
    const bin = path.join(dir, "bin");
    mkdirSync(path.join(root, ".git"), { recursive: true });
    mkdirSync(bin);
    writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({
        name: "fixture",
        packageManager: "pnpm@10.0.0",
        scripts: { lint: "true", test: "true" },
      }),
    );
    writeFileSync(path.join(bin, "claude"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    writeFileSync(
      path.join(bin, "gh"),
      `#!/bin/sh\nif [ "$1" = repo ]; then echo '{"nameWithOwner":"o/r"}'; fi\nexit 0\n`,
      { mode: 0o755 },
    );
    const r = spawnSync(process.execPath, [script, "doctor"], {
      cwd: root,
      encoding: "utf8",
      env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, TMPDIR: tmpdir() },
      timeout: 30_000,
    });
    expect(r.status, r.stderr).toBe(1);
    expect(r.stdout, r.stderr).toMatch(/^✗ package\.json scripts: .*typecheck/m);
    expect(r.stdout).toMatch(/^✓ package manager$/m);
    expect(r.stdout).toMatch(/^✓ gh$/m);
    expect(r.stdout).toMatch(/^✓ claude$/m);
  });
});

describe("zymase build's readiness checks", () => {
  const script = path.join(repoRoot, "bin", "zymase.mjs");
  /** @type {string[]} */
  const made = [];
  afterAll(() => {
    for (const dir of made) rmSync(dir, { recursive: true, force: true });
  });

  it("exits 1 naming a missing test script, before any worktree or run directory", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "zymase-build-checks-"));
    made.push(dir);
    const root = path.join(dir, "repo");
    const bin = path.join(dir, "bin");
    mkdirSync(path.join(root, ".git"), { recursive: true });
    mkdirSync(path.join(root, ".github", "ISSUE_TEMPLATE"), { recursive: true });
    mkdirSync(bin);
    writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({
        name: "fixture",
        packageManager: "pnpm@10.0.0",
        scripts: { lint: "true", typecheck: "true" },
      }),
    );
    writeFileSync(path.join(root, ".github", "ISSUE_TEMPLATE", "factory.yml"), issueTemplate());
    writeFileSync(path.join(bin, "claude"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    const packet = [
      ["What happens", "x"],
      ["Why", "x"],
      ["Suggested fix", "x"],
      ["Scope", "`lib/x.mjs`"],
      ["Non-goals", "x"],
      ["Reproduction", "x"],
      ["Validation", "x"],
      ["No-op rules", "x"],
      ["Found by", "x"],
    ]
      .map(([k, v]) => `### ${k}\n\n${v}\n`)
      .join("\n");
    writeFileSync(
      path.join(dir, "issue.json"),
      JSON.stringify({
        number: 12,
        title: "x",
        state: "OPEN",
        labels: [],
        body: packet,
        comments: [],
      }),
    );
    writeFileSync(
      path.join(bin, "gh"),
      [
        "#!/bin/sh",
        `if [ "$1" = auth ]; then exit 0; fi`,
        `if [ "$1" = repo ]; then echo '{"nameWithOwner":"o/r"}'; exit 0; fi`,
        `if [ "$1" = issue ] && [ "$2" = view ]; then cat "${path.join(dir, "issue.json")}"; exit 0; fi`,
        "exit 1",
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    const r = spawnSync(process.execPath, [script, "build", "12"], {
      cwd: root,
      encoding: "utf8",
      env: { PATH: `${bin}:/usr/bin:/bin`, HOME: dir, TMPDIR: tmpdir() },
      timeout: 30_000,
    });
    expect(r.status, r.stderr).toBe(1);
    expect(r.stderr).toMatch(/^zymase build: package\.json scripts: .*\btest\b/m);
    expect(r.stdout).toBe("");
    expect(existsSync(path.join(root, ".claude", "worktrees"))).toBe(false);
    expect(existsSync(path.join(root, ".factory", "runs"))).toBe(false);
  });
});
