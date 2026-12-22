// @ts-check
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { packetCommand } from "../lib/packet-command.mjs";
import { runSession } from "../lib/session.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

/** An I/O object that records what a command writes, and answers nothing. */
function recordingIo() {
  /** @type {{ out: string[], err: string[], events: any[] }} */
  const seen = { out: [], err: [], events: [] };
  const io = {
    out: (/** @type {string} */ text) => seen.out.push(text),
    err: (/** @type {string} */ text) => seen.err.push(text),
    ask: async (/** @type {string[]} */ questions) => questions.map((q) => ({ q, a: "" })),
    confirm: async (/** @type {string} */ _q, /** @type {boolean} */ fallback) => fallback,
    interactive: false,
    onEvent: (/** @type {any} */ event) => seen.events.push(event),
  };
  return { io, seen };
}

describe("packetCommand with an I/O object", () => {
  it("returns check's exit code and writes its lines through io.out", async () => {
    const { io, seen } = recordingIo();
    const code = await packetCommand(
      {
        command: "check",
        target: path.join(here, "fixtures", "empty-what-happens.md"),
        comment: "",
        opts: { budget: "2", ask: true },
      },
      io,
    );
    expect(code).toBe(1);
    expect(seen.out).toContain('✗ "What happens" is empty: a factory run would escalate');
  });
});

describe("packetCommand with onDraft", () => {
  const savedPath = process.env.PATH;
  /** @type {string[]} */
  const dirs = [];
  afterEach(() => {
    process.env.PATH = savedPath;
    vi.restoreAllMocks();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  const answer = {
    packets: [
      {
        title: "Slow pages",
        sections: { "What happens": "Pages load slowly.", Why: "No cache." },
        reproduced: "not run",
      },
    ],
    questions: [],
  };
  const json = JSON.stringify(answer);
  /**
   * @param {any} event
   * @param {string | null} [parent]
   */
  const stream = (event, parent = null) => ({
    type: "stream_event",
    event,
    parent_tool_use_id: parent,
  });
  const start = (/** @type {string} */ name) => ({
    type: "content_block_start",
    index: 1,
    content_block: { type: "tool_use", id: "t1", name, input: {} },
  });
  const delta = (/** @type {string} */ partial_json, index = 1) => ({
    type: "content_block_delta",
    index,
    delta: { type: "input_json_delta", partial_json },
  });
  const stop = { type: "content_block_stop", index: 1 };
  const ending = [
    {
      type: "assistant",
      message: {
        content: [{ type: "tool_use", id: "t1", name: "StructuredOutput", input: answer }],
      },
    },
    {
      type: "result",
      subtype: "success",
      session_id: "s1",
      total_cost_usd: 0.1,
      duration_ms: 1000,
      structured_output: answer,
    },
  ];

  /**
   * Drafts "slow pages" in a new checkout with a stand-in claude that prints `events`.
   * @param {any[]} events
   */
  async function draft(events) {
    const root = mkdtempSync(path.join(tmpdir(), "zymase-io-"));
    dirs.push(root);
    mkdirSync(path.join(root, ".git"));
    mkdirSync(path.join(root, ".github", "ISSUE_TEMPLATE"), { recursive: true });
    writeFileSync(path.join(root, ".github", "ISSUE_TEMPLATE", "factory.yml"), "name: packet\n");
    writeFileSync(path.join(root, "package.json"), '{"packageManager":"pnpm@9.0.0"}\n');
    const output = path.join(root, "output.jsonl");
    writeFileSync(output, events.map((e) => `${JSON.stringify(e)}\n`).join(""));
    const bin = path.join(root, "bin");
    mkdirSync(bin);
    writeFileSync(path.join(bin, "claude"), `#!/bin/sh\ncat "${output}"\n`, { mode: 0o755 });
    process.env.PATH = `${bin}${path.delimiter}${savedPath}`;
    vi.spyOn(process, "cwd").mockReturnValue(root);
    const { io, seen } = recordingIo();
    /** @type {{ title: string, text: string }[][]} */
    const drafts = [];
    const code = await packetCommand(
      { command: "draft", target: "slow pages", comment: "", opts: { budget: "2", ask: false } },
      { ...io, onDraft: (/** @type {any} */ d) => drafts.push(d) },
    );
    const packets = path.join(root, ".factory", "packets");
    return {
      code,
      seen,
      drafts,
      file: readFileSync(path.join(packets, "slow-pages.md"), "utf8"),
      log: readFileSync(path.join(packets, "slow-pages.jsonl"), "utf8"),
    };
  }

  it("gives the draft so far as the session writes its answer, and logs no stream event", async () => {
    const cut = json.indexOf(" load slowly");
    const { code, seen, drafts, file, log } = await draft([
      stream(start("StructuredOutput")),
      stream(delta(json.slice(0, cut))),
      stream(delta(json.slice(cut))),
      stream(stop),
      ...ending,
    ]);
    expect(code, seen.err.join("\n")).toBe(0);
    expect(drafts[0]).toEqual([
      { title: "Slow pages", text: "# Slow pages\n\n## What happens\n\nPages\n" },
    ]);
    expect(drafts.at(-1)).toEqual([
      {
        title: "Slow pages",
        text: "# Slow pages\n\n## What happens\n\nPages load slowly.\n\n## Why\n\nNo cache.\n",
      },
    ]);
    expect(file).toContain("# Slow pages");
    expect(file).toContain("Pages load slowly.");
    expect(log).toContain('"result"');
    expect(log).not.toContain("stream_event");
    expect(seen.events).toEqual(ending);
  });

  it("ignores a subagent's stream, other tools' input and other blocks", async () => {
    const { code, drafts } = await draft([
      stream(start("StructuredOutput"), "toolu_agent"),
      stream(delta(json), "toolu_agent"),
      stream(stop, "toolu_agent"),
      stream(start("Bash")),
      stream(delta(json)),
      stream(stop),
      stream(start("StructuredOutput")),
      stream(delta(json, 2)),
      stream(stop),
      ...ending,
    ]);
    expect(code).toBe(0);
    expect(drafts).toEqual([]);
  });
});

describe("runSession", () => {
  const savedPath = process.env.PATH;
  /** @type {string[]} */
  const dirs = [];
  const tempDir = () => {
    const dir = mkdtempSync(path.join(tmpdir(), "zymase-io-"));
    dirs.push(dir);
    return dir;
  };
  afterEach(() => {
    process.env.PATH = savedPath;
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("calls onEvent once per stream-json event and resolves with the result event", async () => {
    const bin = tempDir();
    const assistant = {
      type: "assistant",
      message: { content: [{ type: "tool_use", name: "Bash", input: { command: "pnpm test" } }] },
    };
    const result = { type: "result", subtype: "success", total_cost_usd: 0.25 };
    writeFileSync(
      path.join(bin, "claude"),
      `#!/bin/sh\necho '${JSON.stringify(assistant)}'\necho '${JSON.stringify(result)}'\n`,
    );
    chmodSync(path.join(bin, "claude"), 0o755);
    process.env.PATH = `${bin}${path.delimiter}${savedPath}`;
    const work = tempDir();
    const log = path.join(work, "session.jsonl");
    /** @type {any[]} */
    const events = [];
    /** @type {string[]} */
    const err = [];
    const got = await runSession({
      args: [],
      prompt: "hello",
      cwd: work,
      log,
      onEvent: (e) => events.push(e),
      err: (t) => err.push(t),
    });
    expect(events).toEqual([assistant, result]);
    expect(got).toEqual(result);
    expect(err).toEqual(["  Bash pnpm test"]);
    expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(2);
  });

  it("reports a failed spawn through err and does not exit", async () => {
    process.env.PATH = tempDir();
    const work = tempDir();
    /** @type {string[]} */
    const err = [];
    await expect(
      runSession({
        args: [],
        prompt: "hello",
        cwd: work,
        log: path.join(work, "session.jsonl"),
        err: (t) => err.push(t),
      }),
    ).rejects.toMatchObject({ code: 1 });
    expect(err.join("\n")).toMatch(/^could not start claude: /);
  });
});
