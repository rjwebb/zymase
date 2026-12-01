// @ts-check
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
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
