import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ExitError } from "../lib/io.mjs";
import { runSession, sessionCosts, sessionEnv } from "../lib/session.mjs";

describe("sessionEnv", () => {
  const env = {
    PATH: "/usr/bin:/bin",
    HOME: "/Users/op",
    USER: "op",
    LANG: "en_GB.UTF-8",
    LC_ALL: "en_GB.UTF-8",
    TMPDIR: "/var/folders/xy/T/",
    XDG_CACHE_HOME: "/Users/op/.cache",
    GH_TOKEN: "gh-secret",
    GITHUB_TOKEN: "github-secret",
    CLOUDFLARE_API_TOKEN: "cf-secret",
    OPENROUTER_API_KEY: "or-secret",
    ANTHROPIC_API_KEY: "anthropic-secret",
    CLAUDE_CODE_OAUTH_TOKEN: "oauth-secret",
    CLAUDE_CONFIG_DIR: "/Users/op/.claude-alt",
    HTTPS_PROXY: "http://proxy:8080",
    NODE_EXTRA_CA_CERTS: "/etc/ca.pem",
    FOO: "bar",
  };

  it("keeps exactly the allowed variables, with their values", () => {
    expect(sessionEnv(env)).toEqual({
      PATH: "/usr/bin:/bin",
      HOME: "/Users/op",
      USER: "op",
      LANG: "en_GB.UTF-8",
      LC_ALL: "en_GB.UTF-8",
      TMPDIR: "/var/folders/xy/T/",
      XDG_CACHE_HOME: "/Users/op/.cache",
    });
  });

  it("drops tokens, Claude Code settings, proxies and unrelated variables", () => {
    const out = sessionEnv(env);
    for (const name of [
      "GH_TOKEN",
      "GITHUB_TOKEN",
      "CLOUDFLARE_API_TOKEN",
      "OPENROUTER_API_KEY",
      "ANTHROPIC_API_KEY",
      "CLAUDE_CODE_OAUTH_TOKEN",
      "CLAUDE_CONFIG_DIR",
      "HTTPS_PROXY",
      "NODE_EXTRA_CA_CERTS",
      "FOO",
    ])
      expect(out).not.toHaveProperty(name);
  });

  it("leaves out unset variables instead of setting them to undefined", () => {
    const out = sessionEnv({ PATH: "/bin", SHELL: undefined });
    expect(out).toEqual({ PATH: "/bin" });
    expect(Object.keys(out)).toEqual(["PATH"]);
  });
});

describe("runSession with onPartial", () => {
  const savedPath = process.env.PATH;
  afterEach(() => {
    process.env.PATH = savedPath;
  });
  const partial = {
    type: "stream_event",
    event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hi" } },
    parent_tool_use_id: null,
  };
  const assistant = {
    type: "assistant",
    message: { content: [{ type: "tool_use", name: "Read", input: { file_path: "a.md" } }] },
  };
  const result = { type: "result", subtype: "success", total_cost_usd: 0.25 };

  /**
   * Runs a turn of a fake `claude` that prints a stream event, an assistant event and a result.
   * @param {{ onPartial?: (event: any) => void }} [extra]
   */
  async function turn(extra = {}) {
    const dir = mkdtempSync(path.join(tmpdir(), "zymase-session-"));
    const output = path.join(dir, "output.jsonl");
    writeFileSync(
      output,
      [partial, assistant, result].map((e) => `${JSON.stringify(e)}\n`).join(""),
    );
    writeFileSync(path.join(dir, "claude"), `#!/bin/sh\ncat "${output}"\n`);
    chmodSync(path.join(dir, "claude"), 0o755);
    process.env.PATH = `${dir}:${savedPath}`;
    const log = path.join(dir, "session.jsonl");
    /** @type {any[]} */
    const events = [];
    /** @type {string[]} */
    const err = [];
    const got = await runSession({
      args: [],
      prompt: "hi",
      cwd: dir,
      log,
      onEvent: (e) => events.push(e),
      err: (t) => err.push(t),
      ...extra,
    });
    const logged = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    return { got, events, err, logged };
  }

  it("gives stream events to onPartial only, not to the log or onEvent", async () => {
    /** @type {any[]} */
    const partials = [];
    const { got, events, err, logged } = await turn({ onPartial: (e) => partials.push(e) });
    expect(partials).toEqual([partial]);
    expect(events).toEqual([assistant, result]);
    expect(logged).toEqual([assistant, result]);
    expect(err).toEqual(["  Read a.md"]);
    expect(got).toEqual(result);
  });

  it("logs and passes on every event without onPartial", async () => {
    const { events, logged } = await turn();
    expect(events).toEqual([partial, assistant, result]);
    expect(logged).toEqual([partial, assistant, result]);
  });
});

describe("runSession with a signal", () => {
  const savedPath = process.env.PATH;
  afterEach(() => {
    process.env.PATH = savedPath;
  });

  /** A fake `claude` on PATH that writes one event and then waits. */
  function fakeClaude() {
    const dir = mkdtempSync(path.join(tmpdir(), "zymase-session-"));
    const bin = path.join(dir, "claude");
    writeFileSync(bin, `#!/bin/sh\necho '{"type":"system","subtype":"init"}'\nexec sleep 30\n`);
    chmodSync(bin, 0o755);
    process.env.PATH = `${dir}:${savedPath}`;
    return { dir, log: path.join(dir, "session.jsonl") };
  }

  it("kills the turn when the signal aborts, and rejects with exit code 130", async () => {
    const { dir, log } = fakeClaude();
    const controller = new AbortController();
    /** @type {any[]} */
    const events = [];
    /** @type {string[]} */
    const errs = [];
    const turn = runSession({
      args: [],
      prompt: "hi",
      cwd: dir,
      log,
      signal: controller.signal,
      onEvent: (e) => {
        events.push(e);
        controller.abort();
      },
      err: (t) => errs.push(t),
    });
    await expect(turn).rejects.toEqual(new ExitError(130));
    expect(events).toEqual([{ type: "system", subtype: "init" }]);
    expect(errs).toContain("stopping the session");
    expect(readFileSync(log, "utf8")).toContain('"init"');
  });

  it("rejects at once for a signal already aborted", async () => {
    const { dir, log } = fakeClaude();
    const turn = runSession({ args: [], prompt: "hi", cwd: dir, log, signal: AbortSignal.abort() });
    await expect(turn).rejects.toMatchObject({ code: 130 });
  });
});

describe("runSession after the result", () => {
  const savedPath = process.env.PATH;
  afterEach(() => {
    process.env.PATH = savedPath;
  });

  /**
   * A fake `claude` on PATH that starts a background task of `taskType`,
   * writes its result and then waits, as print mode does for a task still running.
   * @param {string} taskType
   */
  function fakeClaude(taskType) {
    const dir = mkdtempSync(path.join(tmpdir(), "zymase-session-"));
    const bin = path.join(dir, "claude");
    const started = JSON.stringify({
      type: "system",
      subtype: "task_started",
      task_id: "t1",
      task_type: taskType,
    });
    const result = JSON.stringify({ type: "result", structured_output: { state: "ESCALATE" } });
    writeFileSync(bin, `#!/bin/sh\necho '${started}'\necho '${result}'\nexec sleep 30\n`);
    chmodSync(bin, 0o755);
    process.env.PATH = `${dir}:${savedPath}`;
    return { dir, log: path.join(dir, "session.jsonl") };
  }

  it("stops claude and keeps the result when only a background command is left", async () => {
    const { dir, log } = fakeClaude("local_bash");
    /** @type {string[]} */
    const errs = [];
    const result = await runSession({
      args: [],
      prompt: "hi",
      cwd: dir,
      log,
      settleMs: 50,
      err: (t) => errs.push(t),
    });
    expect(result.structured_output).toEqual({ state: "ESCALATE" });
    expect(errs.join("\n")).toContain("only waiting on background commands");
  });

  it("keeps waiting while a subagent is still running", async () => {
    const { dir, log } = fakeClaude("local_agent");
    const controller = new AbortController();
    const turn = runSession({
      args: [],
      prompt: "hi",
      cwd: dir,
      log,
      settleMs: 50,
      signal: controller.signal,
      err: () => {},
    });
    const early = await Promise.race([
      turn.then(
        () => "settled",
        () => "settled",
      ),
      new Promise((r) => setTimeout(() => r("waiting"), 500)),
    ]);
    controller.abort();
    await expect(turn).rejects.toMatchObject({ code: 130 });
    expect(early).toBe("waiting");
  });

  /**
   * A fake `claude` on PATH that echoes the given events, one per line, and
   * exits, as job 6 did once its subagent had reported.
   * @param {any[]} events
   */
  function echoClaude(events) {
    const dir = mkdtempSync(path.join(tmpdir(), "zymase-session-"));
    const bin = path.join(dir, "claude");
    writeFileSync(
      bin,
      `#!/bin/sh\n${events.map((e) => `echo '${JSON.stringify(e)}'`).join("\n")}\n`,
    );
    chmodSync(bin, 0o755);
    process.env.PATH = `${dir}:${savedPath}`;
    return { dir, log: path.join(dir, "session.jsonl") };
  }

  /** @param {string} type */
  const started = (type) => ({
    type: "system",
    subtype: "task_started",
    task_id: "a9345257276aa6d2c",
    task_type: type,
  });
  const claimed = {
    type: "assistant",
    parent_tool_use_id: null,
    message: {
      content: [
        {
          type: "tool_use",
          name: "StructuredOutput",
          input: { state: "RETRYABLE_FAILURE", summary: "told to end", uncertainty: "-" },
        },
      ],
    },
  };
  const notified = {
    type: "system",
    subtype: "task_notification",
    task_id: "a9345257276aa6d2c",
    status: "completed",
  };
  const finalResult = {
    type: "result",
    session_id: "s-1",
    structured_output: { state: "RETRYABLE_FAILURE" },
  };

  it("marks a claim given while a subagent was still running", async () => {
    const { dir, log } = echoClaude([started("local_agent"), claimed, notified, finalResult]);
    /** @type {any[]} */
    const events = [];
    const result = await runSession({
      args: [],
      prompt: "hi",
      cwd: dir,
      log,
      onEvent: (e) => events.push(e),
      err: () => {},
    });
    expect(result).toMatchObject({ session_id: "s-1", claimedBeforeAgents: true });
    // The event passed on is not changed.
    expect(events.at(-1)).not.toHaveProperty("claimedBeforeAgents");
  });

  it("does not mark a claim given after the subagent reported", async () => {
    const { dir, log } = echoClaude([started("local_agent"), notified, claimed, finalResult]);
    const result = await runSession({ args: [], prompt: "hi", cwd: dir, log, err: () => {} });
    expect(result.session_id).toBe("s-1");
    expect(result).not.toHaveProperty("claimedBeforeAgents");
  });

  it("does not mark a claim given while only a background command ran", async () => {
    const { dir, log } = echoClaude([started("local_bash"), claimed, notified, finalResult]);
    const result = await runSession({ args: [], prompt: "hi", cwd: dir, log, err: () => {} });
    expect(result.session_id).toBe("s-1");
    expect(result).not.toHaveProperty("claimedBeforeAgents");
  });

  it("does not mark a subagent's own StructuredOutput", async () => {
    const { dir, log } = echoClaude([
      started("local_agent"),
      { ...claimed, parent_tool_use_id: "toolu_1" },
      notified,
      finalResult,
    ]);
    const result = await runSession({ args: [], prompt: "hi", cwd: dir, log, err: () => {} });
    expect(result).not.toHaveProperty("claimedBeforeAgents");
  });
});

describe("sessionCosts", () => {
  const result = (session_id, total_cost_usd) => ({ type: "result", session_id, total_cost_usd });

  it("counts a session once, at its latest total", () => {
    const costs = sessionCosts();
    for (let i = 0; i < 3; i++) costs.add(result("job6", 17.703973));
    expect(costs.total()).toBeCloseTo(17.703973, 9);
  });

  it("counts a resumed session's running total, not the sum of its turns", () => {
    const costs = sessionCosts();
    costs.add(result("95de05a6", 1.7969016));
    costs.add(result("95de05a6", 1.9977742));
    expect(costs.total()).toBeCloseTo(1.9977742, 9);
  });

  it("adds distinct sessions", () => {
    const costs = sessionCosts();
    costs.add(result("a", 1));
    costs.add(result("b", 0.5));
    costs.add(result("a", 1.25));
    expect(costs.total()).toBeCloseTo(1.75, 9);
  });

  it("skips what is not a result with a numeric total, and keys results with no session_id together", () => {
    const costs = sessionCosts();
    costs.add(null);
    costs.add({ type: "assistant", session_id: "a", total_cost_usd: 9 });
    costs.add({ type: "result", session_id: "a" });
    costs.add({ type: "result", total_cost_usd: 0.25 });
    costs.add({ type: "result", total_cost_usd: 0.5 });
    expect(costs.total()).toBeCloseTo(0.5, 9);
  });

  it("subtracts a base already counted elsewhere", () => {
    const costs = sessionCosts(new Map([["s1", 1.25]]));
    expect(costs.total()).toBe(0);
    costs.add(result("s1", 1.75));
    costs.add(result("s2", 0.1));
    expect(costs.total()).toBeCloseTo(0.6, 9);
  });
});
