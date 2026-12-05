import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ExitError } from "../lib/io.mjs";
import { runSession, sessionEnv } from "../lib/session.mjs";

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

describe("runSession after the result event", () => {
  const savedPath = process.env.PATH;
  afterEach(() => {
    process.env.PATH = savedPath;
  });

  /**
   * A fake `claude` on PATH running `script` after its shebang line.
   * @param {string} script
   */
  function fakeClaude(script) {
    const dir = mkdtempSync(path.join(tmpdir(), "zymase-session-"));
    const bin = path.join(dir, "claude");
    writeFileSync(bin, `#!/bin/sh\n${script}\n`);
    chmodSync(bin, 0o755);
    process.env.PATH = `${dir}:${savedPath}`;
    return { dir, log: path.join(dir, "session.jsonl") };
  }

  it("stops a claude that keeps running after its result, as a pending background task makes it, and resolves with the last result", async () => {
    const { dir, log } = fakeClaude(
      [
        `echo '{"type":"result","subtype":"success","result":"first"}'`,
        `echo '{"type":"result","subtype":"success","result":"second"}'`,
        "exec sleep 30",
      ].join("\n"),
    );
    /** @type {string[]} */
    const errs = [];
    const started = Date.now();
    const result = await runSession({
      args: [],
      prompt: "hi",
      cwd: dir,
      log,
      resultGraceMs: 50,
      err: (t) => errs.push(t),
    });
    expect(result).toEqual({ type: "result", subtype: "success", result: "second" });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(errs).toContain("the session wrote its result but has not exited; stopping it");
    expect(readFileSync(log, "utf8")).toContain('"second"');
  });

  it("leaves a claude that exits after its result alone", async () => {
    const { dir, log } = fakeClaude(`echo '{"type":"result","subtype":"success","result":"done"}'`);
    /** @type {string[]} */
    const errs = [];
    const result = await runSession({
      args: [],
      prompt: "hi",
      cwd: dir,
      log,
      resultGraceMs: 50,
      err: (t) => errs.push(t),
    });
    expect(result).toEqual({ type: "result", subtype: "success", result: "done" });
    await new Promise((r) => setTimeout(r, 100));
    expect(errs).toEqual([]);
  });
});
