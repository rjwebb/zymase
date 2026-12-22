// @ts-check
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  MIN_CODEX_VERSION,
  permissionProfile,
  runCodexSession,
  strictSchema,
} from "../lib/codex.mjs";
import { SECTION_ORDER } from "../lib/factory.mjs";
import { ExitError } from "../lib/io.mjs";
import { DRAFT_SCHEMA } from "../lib/packet.mjs";

// The real codex never runs here: a stand-in on PATH answers --version, saves
// each session's arguments, stdin and schema file, and prints fixture JSONL.

const dirs = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** A directory with a stand-in `codex` in its `bin`, and what it was called with. */
function standIn() {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "zymase-codex-")));
  dirs.push(dir);
  const bin = path.join(dir, "bin");
  mkdirSync(bin);
  const files = {
    version: path.join(dir, "version.txt"),
    events: path.join(dir, "events.jsonl"),
    calls: path.join(dir, "calls.jsonl"),
    hang: path.join(dir, "hang"),
  };
  writeFileSync(files.version, `codex-cli ${MIN_CODEX_VERSION}\n`);
  writeFileSync(
    path.join(bin, "codex"),
    `#!${process.execPath}
const fs = require("node:fs");
const files = ${JSON.stringify(files)};
const args = process.argv.slice(2);
if (args[0] === "--version") {
  process.stdout.write(fs.readFileSync(files.version));
} else {
  const stdin = fs.readFileSync(0, "utf8");
  const schemaFile = args[args.indexOf("--output-schema") + 1];
  const schema = JSON.parse(fs.readFileSync(schemaFile, "utf8"));
  fs.appendFileSync(files.calls, JSON.stringify({ args, stdin, schemaFile, schema }) + "\\n");
  process.stdout.write(fs.readFileSync(files.events));
  if (fs.existsSync(files.hang)) setTimeout(() => {}, 30_000);
}
`,
    { mode: 0o755 },
  );
  return {
    dir,
    bin,
    files,
    /** @param {any[]} events */
    answer: (events) =>
      writeFileSync(files.events, events.map((e) => `${JSON.stringify(e)}\n`).join("")),
    /** @returns {{ args: string[], stdin: string, schemaFile: string, schema: any }[]} */
    calls: () =>
      existsSync(files.calls)
        ? readFileSync(files.calls, "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line))
        : [],
  };
}

/** The entries of the profile's inline TOML table among codex's arguments. @param {string[]} args */
function profileOf(args) {
  const table = args.find((a) => a.startsWith("permissions.zymase.filesystem="));
  expect(table).toMatch(/^permissions\.zymase\.filesystem=\{.*\}$/);
  return Object.fromEntries(
    [...String(table).matchAll(/("(?:[^"\\]|\\.)*")="(\w+)"/g)].map((m) => [
      JSON.parse(m[1]),
      m[2],
    ]),
  );
}

const usage = { input_tokens: 10, cached_input_tokens: 0, output_tokens: 5 };
const started = { type: "thread.started", thread_id: "t1" };
const completed = { type: "turn.completed", usage };
/** @param {string} text */
const message = (text) => ({
  type: "item.completed",
  item: { id: "item_9", type: "agent_message", text },
});

describe("permissionProfile", () => {
  const odd = '/r/my "odd" dir/a.b';
  const denyRead = ["/h/.ssh", "/h/.config/gh", odd, "/r/**/.env"];

  it("reads everything but the denied paths, and writes nothing, for read-only", () => {
    const args = permissionProfile({ sandbox: "read-only", denyRead });
    expect(args.filter((_, i) => i % 2 === 0)).toEqual(["-c", "-c"]);
    expect(args[1]).toBe('default_permissions="zymase"');
    expect(profileOf(args)).toEqual({
      ":root": "read",
      "/h/.ssh": "deny",
      "/h/.config/gh": "deny",
      [odd]: "deny",
      "/r/**/.env": "deny",
      "/r/**/.env/**": "deny",
      "/r/.env": "deny",
    });
  });

  it("also writes in the workspace and the temporary directory for workspace-write", () => {
    const profile = profileOf(permissionProfile({ sandbox: "workspace-write", denyRead }));
    expect(Object.keys(profile).filter((p) => profile[p] === "write")).toEqual([
      ":workspace_roots",
      realpathSync(tmpdir()),
    ]);
    for (const p of denyRead) expect(profile[p]).toBe("deny");
  });

  it("names a path given twice once, since TOML refuses a repeated key", () => {
    const args = permissionProfile({ sandbox: "read-only", denyRead: ["/h/.ssh", "/h/.ssh"] });
    expect(args[3].match(/\.ssh/g)).toHaveLength(1);
  });

  it("refuses an empty or missing denyRead, a relative path and an unknown sandbox", () => {
    expect(() => permissionProfile({ sandbox: "read-only", denyRead: [] })).toThrow(/denyRead/);
    expect(() =>
      permissionProfile({ sandbox: "read-only", denyRead: /** @type {any} */ (undefined) }),
    ).toThrow(/denyRead/);
    expect(() => permissionProfile({ sandbox: "read-only", denyRead: [".env"] })).toThrow(/\.env/);
    expect(() =>
      permissionProfile({ sandbox: /** @type {any} */ ("danger-full-access"), denyRead }),
    ).toThrow(/sandbox/);
  });
});

describe("strictSchema", () => {
  /** Every object schema in `schema`. @param {any} schema @returns {any[]} */
  const objects = (schema) =>
    schema && typeof schema === "object"
      ? [...(schema.properties ? [schema] : []), ...Object.values(schema).flatMap(objects)]
      : [];

  it("requires every property and allows no other at every depth, optional ones allowing null", () => {
    const before = JSON.stringify(DRAFT_SCHEMA);
    const strict = strictSchema(DRAFT_SCHEMA);
    expect(JSON.stringify(DRAFT_SCHEMA)).toBe(before);
    const all = objects(strict);
    expect(all).toHaveLength(3);
    for (const o of all) {
      expect(o.additionalProperties).toBe(false);
      expect(o.required).toEqual(Object.keys(o.properties));
    }
    const packet = strict.properties.packets.items;
    expect(packet.properties.reproduction_output.anyOf).toContainEqual({ type: "null" });
    expect(packet.properties.sections.properties["Blocked by"]).toEqual({
      anyOf: [{ type: "string" }, { type: "null" }],
    });
    expect(packet.properties.title).toEqual(DRAFT_SCHEMA.properties.packets.items.properties.title);
  });
});

describe("runCodexSession", () => {
  const savedPath = process.env.PATH;
  /** @type {ReturnType<typeof standIn>} */
  let codex;
  /** @type {string[]} */
  let errs;
  /** @type {any[]} */
  let events;
  /** @type {string} */
  let log;
  beforeEach(() => {
    codex = standIn();
    process.env.PATH = `${codex.bin}:${savedPath}`;
    errs = [];
    events = [];
    log = path.join(codex.dir, "session.jsonl");
    codex.answer([started, message('{"a":"x"}'), completed]);
  });
  afterEach(() => {
    process.env.PATH = savedPath;
  });

  /** @param {Partial<Parameters<typeof runCodexSession>[0]>} [over] */
  const run = (over = {}) =>
    runCodexSession({
      rules: "The rules.",
      schema: {
        type: "object",
        required: ["a"],
        properties: { a: { type: "string" }, b: { type: "string" } },
      },
      sandbox: "read-only",
      denyRead: ["/h/.ssh", "/r/**/.env"],
      prompt: "The prompt.",
      cwd: codex.dir,
      log,
      onEvent: (e) => events.push(e),
      err: (t) => errs.push(t),
      ...over,
    });
  const translated = () => events.filter((e) => e.type === "assistant" || e.type === "user");

  it("starts a new session with every option, the rules and the prompt on stdin", async () => {
    await run({ model: "gpt-x", effort: "high", images: ["/i/1.png", "/i/2.png"] });
    const [call] = codex.calls();
    expect(call.args).toEqual([
      "exec",
      "--json",
      "--skip-git-repo-check",
      "--ignore-user-config",
      "--image",
      "/i/1.png",
      "/i/2.png",
      ...permissionProfile({ sandbox: "read-only", denyRead: ["/h/.ssh", "/r/**/.env"] }),
      "-c",
      'approval_policy="never"',
      "-c",
      'web_search="disabled"',
      "--output-schema",
      call.schemaFile,
      "--model",
      "gpt-x",
      "-c",
      'model_reasoning_effort="high"',
      "-",
    ]);
    expect(call.stdin).toBe("The rules.\n\nThe prompt.");
    expect(call.schema.required).toEqual(["a", "b"]);
    expect(existsSync(path.dirname(call.schemaFile))).toBe(false);
  });

  it("resumes a session with the prompt alone, under the same profile", async () => {
    await run({ resumeId: "t0" });
    const [{ args, stdin }] = codex.calls();
    expect(args.slice(-3)).toEqual(["resume", "t0", "-"]);
    expect(args.indexOf("--output-schema")).toBeLessThan(args.indexOf("resume"));
    expect(args).not.toContain("--image");
    expect(args).not.toContain("--model");
    expect(args.join(" ")).not.toContain("model_reasoning_effort");
    expect(profileOf(args)).toMatchObject({ "/h/.ssh": "deny", "/r/.env": "deny" });
    expect(stdin).toBe("The prompt.");
  });

  it("also denies the file a denied symlink leads to", async () => {
    const real = path.join(codex.dir, "dotfiles-ssh");
    const link = path.join(codex.dir, ".ssh");
    mkdirSync(real);
    symlinkSync(real, link);
    await run({ denyRead: [link] });
    expect(profileOf(codex.calls()[0].args)).toMatchObject({ [link]: "deny", [real]: "deny" });
  });

  it("translates a turn's events into Claude's shape, in the log after the raw ones", async () => {
    const raw = [
      started,
      { type: "turn.started" },
      { type: "item.completed", item: { id: "r", type: "reasoning", text: "Hmm" } },
      {
        type: "item.started",
        item: { id: "c1", type: "command_execution", command: "git log", status: "in_progress" },
      },
      {
        type: "item.completed",
        item: {
          id: "c1",
          type: "command_execution",
          command: "git log",
          aggregated_output: "abc",
          exit_code: 0,
          status: "completed",
        },
      },
      {
        type: "item.completed",
        item: {
          id: "c2",
          type: "command_execution",
          command: "false",
          aggregated_output: "",
          exit_code: 1,
          status: "failed",
        },
      },
      {
        type: "item.completed",
        item: {
          id: "f",
          type: "file_change",
          changes: [
            { path: "a.mjs", kind: "update" },
            { path: "b.mjs", kind: "add" },
          ],
          status: "completed",
        },
      },
      { type: "item.completed", item: { id: "z", type: "todo_list", items: [] } },
      { type: "something.new" },
      message("not JSON"),
      message('{"a":"x","b":null,"c":[{"d":null,"e":1}]}'),
      completed,
    ];
    codex.answer(raw);
    const result = await run({ model: "gpt-x" });

    expect(events[0]).toEqual({
      type: "system",
      subtype: "init",
      session_id: "t1",
      cwd: codex.dir,
      model: "gpt-x",
    });
    const use = (
      /** @type {string} */ id,
      /** @type {string} */ name,
      /** @type {any} */ input,
    ) => [{ type: "tool_use", id, name, input }];
    expect(translated().map((e) => [e.type, e.message.content])).toEqual([
      ["assistant", [{ type: "thinking", thinking: "Hmm" }]],
      ["assistant", use("c1", "Bash", { command: "git log" })],
      ["user", [{ type: "tool_result", tool_use_id: "c1", content: "abc", is_error: false }]],
      ["assistant", use("c2", "Bash", { command: "false" })],
      ["user", [{ type: "tool_result", tool_use_id: "c2", content: "", is_error: true }]],
      ["assistant", use("f-0", "Edit", { file_path: "a.mjs" })],
      ["user", [{ type: "tool_result", tool_use_id: "f-0", content: "update", is_error: false }]],
      ["assistant", use("f-1", "Edit", { file_path: "b.mjs" })],
      ["user", [{ type: "tool_result", tool_use_id: "f-1", content: "add", is_error: false }]],
      ["assistant", [{ type: "text", text: "not JSON" }]],
      ["assistant", [{ type: "text", text: '{"a":"x","b":null,"c":[{"d":null,"e":1}]}' }]],
    ]);
    expect(result).toEqual({
      type: "result",
      subtype: "success",
      runner: "codex",
      session_id: "t1",
      duration_ms: expect.any(Number),
      result: '{"a":"x","b":null,"c":[{"d":null,"e":1}]}',
      structured_output: { a: "x", c: [{ e: 1 }] },
      usage,
    });
    expect(events.at(-1)).toEqual(result);
    expect(errs).toEqual(["  Bash git log", "  Bash false", "  Edit a.mjs", "  Edit b.mjs"]);

    const logged = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(logged.slice(0, 2)).toEqual([started, events[0]]);
    expect(logged.filter((e) => raw.some((r) => JSON.stringify(r) === JSON.stringify(e)))).toEqual(
      raw,
    );
    expect(logged).toHaveLength(raw.length + events.length);
  });

  it("leaves structured_output and model out when there are none", async () => {
    codex.answer([started, message("Sorry."), completed]);
    const result = await run();
    expect(result.result).toBe("Sorry.");
    expect(result).not.toHaveProperty("structured_output");
    expect(events[0]).not.toHaveProperty("model");
  });

  it("resolves with an error result for turn.failed, and only prints a plain error", async () => {
    codex.answer([
      started,
      { type: "error", message: "reconnecting" },
      message('{"a":"x"}'),
      { type: "turn.failed", error: { message: "out of quota" } },
    ]);
    const result = await run();
    expect(result).toMatchObject({
      type: "result",
      subtype: "error",
      is_error: true,
      runner: "codex",
      session_id: "t1",
    });
    expect(result).not.toHaveProperty("structured_output");
    expect(errs).toEqual(["reconnecting", "out of quota"]);
    expect(events.map((e) => e.type)).toEqual(["system", "assistant", "result"]);
  });

  it("resolves with null when the turn never ends", async () => {
    codex.answer([started]);
    expect(await run()).toBeNull();
  });

  it("stops codex when the signal aborts, and removes the schema file", async () => {
    codex.answer([started]);
    writeFileSync(codex.files.hang, "");
    const controller = new AbortController();
    const turn = run({ signal: controller.signal, onEvent: () => controller.abort() });
    await expect(turn).rejects.toEqual(new ExitError(130));
    expect(errs).toContain("stopping the session");
    expect(existsSync(path.dirname(codex.calls()[0].schemaFile))).toBe(false);
  });

  it("stops codex at the timeout", async () => {
    codex.answer([started]);
    writeFileSync(codex.files.hang, "");
    expect(await run({ timeoutMs: 1500 })).toBeNull();
    expect(errs.join("\n")).toContain("stopping it");
  });

  it("rejects with exit code 1 when codex is not on PATH", async () => {
    process.env.PATH = path.join(codex.dir, "nothing");
    await expect(run()).rejects.toEqual(new ExitError(1));
    expect(errs.join("\n")).toMatch(/^could not start codex: /);
  });

  it.each([
    ["codex-cli 0.9.0", "0.9.0"],
    [`codex-cli ${MIN_CODEX_VERSION}-alpha.1`, `${MIN_CODEX_VERSION}-alpha.1`],
    ["who knows", "who knows"],
    ["", "nothing"],
  ])("starts no session when codex --version prints %j", async (printed, found) => {
    writeFileSync(codex.files.version, `${printed}\n`);
    await expect(run()).rejects.toEqual(new ExitError(1));
    expect(errs.join("\n")).toContain(found);
    expect(errs.join("\n")).toContain(MIN_CODEX_VERSION);
    expect(codex.calls()).toEqual([]);
  });

  it.each(["codex-cli 1.0.0", "codex-cli 0.1000.0"])("accepts the later %s", async (printed) => {
    writeFileSync(codex.files.version, `${printed}\n`);
    expect(await run()).toMatchObject({ subtype: "success" });
  });

  it("starts nothing without denied paths", async () => {
    await expect(run({ denyRead: [] })).rejects.toThrow(/denyRead/);
    expect(codex.calls()).toEqual([]);
  });
});

describe("draft and revise --runner", () => {
  const script = path.resolve(import.meta.dirname, "..", "bin", "zymase.mjs");
  const sections = Object.fromEntries(SECTION_ORDER.map((s) => [s, `${s} of \`lib/a.mjs\``]));
  const answer = {
    packets: [
      {
        title: "One",
        sections: { ...sections, "Blocked by": null },
        reproduced: "fails",
        reproduction_output: null,
      },
    ],
    questions: ["(a) or (b)?"],
  };

  /** A checkout with stand-ins for codex, claude and gh. */
  function checkout() {
    const codex = standIn();
    const root = path.join(codex.dir, "repo");
    mkdirSync(path.join(root, ".git"), { recursive: true });
    mkdirSync(path.join(root, ".github", "ISSUE_TEMPLATE"), { recursive: true });
    mkdirSync(path.join(root, ".factory"));
    writeFileSync(path.join(root, ".github", "ISSUE_TEMPLATE", "factory.yml"), "name: packet\n");
    writeFileSync(path.join(root, "package.json"), '{"packageManager":"pnpm@9.0.0"}\n');
    writeFileSync(
      path.join(root, ".factory", "config.json"),
      JSON.stringify({ denyRead: [".dev.vars"] }),
    );
    codex.answer([started, message(JSON.stringify(answer)), completed]);
    const argv = path.join(codex.dir, "claude-argv.txt");
    const claudeAnswer = path.join(codex.dir, "claude.jsonl");
    writeFileSync(
      claudeAnswer,
      `${JSON.stringify({
        type: "result",
        subtype: "success",
        session_id: "s1",
        total_cost_usd: 0.1,
        duration_ms: 1000,
        structured_output: {
          packets: [{ title: "One", sections, reproduced: "fails" }],
          questions: [],
        },
      })}\n`,
    );
    writeFileSync(
      path.join(codex.bin, "claude"),
      `#!/bin/sh\nprintf '%s\\n' "$@" > "${argv}"\ncat "${claudeAnswer}"\n`,
      { mode: 0o755 },
    );
    writeFileSync(
      path.join(codex.bin, "gh"),
      `#!/bin/sh\ncase "$1 $2" in\n"repo view") echo '{"nameWithOwner":"o/r"}';;\n"issue create") echo https://github.com/o/r/issues/7;;\nesac\n`,
      { mode: 0o755 },
    );
    const packets = path.join(root, ".factory", "packets");
    const node = (/** @type {string[]} */ ...args) =>
      spawnSync(process.execPath, args, {
        cwd: root,
        encoding: "utf8",
        env: { PATH: `${codex.bin}:/usr/bin:/bin`, HOME: codex.dir, TMPDIR: codex.dir },
        timeout: 20_000,
      });
    return {
      codex,
      root,
      packets,
      node,
      claudeArgs: () => (existsSync(argv) ? readFileSync(argv, "utf8").split("\n") : null),
      run: (/** @type {string[]} */ ...args) => node(script, ...args),
    };
  }

  it("resumes its own codex session with the answers to its questions", () => {
    const c = checkout();
    const command = path.resolve(import.meta.dirname, "..", "lib", "packet-command.mjs");
    // Questions are asked only at a terminal, so this answers them through an I/O of its own.
    const r = c.node(
      "--input-type=module",
      "-e",
      `import { packetCommand } from ${JSON.stringify(command)};
      const io = {
        out: console.log,
        err: console.error,
        ask: async (questions) => questions.map((q) => ({ q, a: "b" })),
        confirm: async () => true,
        interactive: true,
        onEvent: () => {},
      };
      const opts = { runner: "codex", budget: "10", ask: true };
      process.exitCode = await packetCommand(
        { command: "draft", target: "slow pages", comment: "", opts },
        io,
      );`,
    );
    expect(r.status, r.stderr).toBe(0);
    const [first, second, ...more] = c.codex.calls();
    expect(more).toEqual([]);
    expect(first.args).not.toContain("resume");
    expect(second.args.slice(-3)).toEqual(["resume", "t1", "-"]);
    expect(second.stdin).toMatch(/^The owner answered your questions\./);
    expect(second.stdin).toContain("Q: (a) or (b)?\nA: b");
    expect(r.stderr.match(/--budget is not applied/g)).toHaveLength(1);
  });

  it("drafts with codex, without starting claude", () => {
    const c = checkout();
    const r = c.run("draft", "slow pages", "--runner", "codex", "--no-ask", "--model", "gpt-x");
    expect(r.status, r.stderr).toBe(0);
    expect(c.claudeArgs()).toBeNull();
    const draft = readFileSync(path.join(c.packets, "slow-pages.md"), "utf8");
    expect(draft).toContain("# One");
    expect(draft).not.toContain("Blocked by");
    expect(r.stdout).toContain("(a) or (b)?");
    expect(r.stdout).toContain("session cost: not reported by codex");
    expect(r.stdout).not.toContain("$");
    expect(r.stderr.match(/--budget is not applied/g)).toHaveLength(1);

    const [{ args, stdin }] = c.codex.calls();
    const profile = profileOf(args);
    for (const p of [
      path.join(c.codex.dir, ".ssh"),
      path.join(c.codex.dir, ".codex"),
      path.join(c.root, ".env"),
      path.join(c.root, "**/.env"),
      path.join(c.root, ".dev.vars"),
      path.join(c.root, ".factory/log"),
    ])
      expect(profile[p], p).toBe("deny");
    expect(Object.values(profile)).not.toContain("write");
    expect(args).not.toContain("--sandbox");
    expect(args.join(" ")).not.toContain("sandbox_mode");
    expect(args[args.indexOf("--model") + 1]).toBe("gpt-x");
    expect(stdin).toContain("You draft task packets");
    expect(stdin).toContain("no Read, Glob or Grep tools");
    expect(stdin).toContain("slow pages");
  });

  it("revises a codex draft with a new codex session by default", () => {
    const c = checkout();
    expect(c.run("draft", "slow pages", "--runner", "codex", "--no-ask").status).toBe(0);
    const r = c.run("revise", "slow-pages", "shorter please", "--no-ask");
    expect(r.status, r.stderr).toBe(0);
    expect(c.claudeArgs()).toBeNull();
    const [, call] = c.codex.calls();
    expect(call.args).not.toContain("resume");
    expect(profileOf(call.args)[path.join(c.codex.dir, ".ssh")]).toBe("deny");
    expect(call.stdin).toContain("You draft task packets");
    expect(call.stdin).toContain("Comment: shorter please");
    expect(call.stdin).toContain("# One");
  });

  it("revises a codex draft with --runner claude in a new claude session, counting its whole cost", () => {
    const c = checkout();
    expect(c.run("draft", "slow pages", "--runner", "codex", "--no-ask").status).toBe(0);
    const r = c.run("revise", "slow-pages", "shorter", "--runner", "claude", "--no-ask");
    expect(r.status, r.stderr).toBe(0);
    expect(c.claudeArgs()).not.toContain("--resume");
    expect(c.claudeArgs()).not.toContain("--fork-session");
    expect(r.stdout).toContain("$0.10");
    expect(c.codex.calls()).toHaveLength(1);
    // The draft was last worked on by claude, so revise now resumes that session.
    expect(c.run("revise", "slow-pages", "shorter", "--no-ask").status).toBe(0);
    expect(c.claudeArgs()).toEqual(expect.arrayContaining(["--resume", "s1", "--fork-session"]));
  });

  it("revises a claude draft with --runner codex in a new codex session", () => {
    const c = checkout();
    expect(c.run("draft", "slow pages", "--no-ask").status).toBe(0);
    expect(c.codex.calls()).toEqual([]);
    const r = c.run("revise", "slow-pages", "shorter", "--runner", "codex", "--no-ask");
    expect(r.status, r.stderr).toBe(0);
    expect(c.codex.calls()).toHaveLength(1);
    expect(c.codex.calls()[0].args).not.toContain("resume");
  });

  it("posts each draft with the footer of the runner in its log", () => {
    const c = checkout();
    expect(c.run("draft", "slow pages", "--runner", "codex", "--no-ask").status).toBe(0);
    expect(c.run("draft", "dark mode", "--no-ask").status).toBe(0);
    /** @param {string} key */
    const posted = (key) => {
      const r = c.run("post", path.join(c.packets, `${key}.md`));
      expect(r.status, r.stderr).toBe(0);
      return readFileSync(path.join(c.packets, `${key}.body.md`), "utf8");
    };
    // Posted first with a placeholder for the other draft, which posting that one fills in.
    const file = path.join(c.packets, "slow-pages.md");
    writeFileSync(file, `${readFileSync(file, "utf8").trimEnd()}\n\nSee #draft-dark-mode.\n`);
    expect(posted("slow-pages")).toContain("by a Codex session.</sub>");
    expect(posted("dark-mode")).toContain("by a Claude Code session.</sub>");
    const filled = readFileSync(path.join(c.packets, "slow-pages.body.md"), "utf8");
    expect(filled).toContain("See #7.");
    expect(filled).toContain("by a Codex session.</sub>");
  });

  it.each([[["draft", "slow pages"]], [["revise", "slow-pages", "shorter"]]])(
    "refuses an unknown runner for %j with exit 2",
    (args) => {
      const r = spawnSync(process.execPath, [script, ...args, "--runner", "other"], {
        encoding: "utf8",
        env: { PATH: "" },
      });
      expect(r.status).toBe(2);
      expect(r.stderr).toContain("claude, codex");
    },
  );
});
