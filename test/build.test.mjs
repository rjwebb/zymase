// @ts-check
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  build,
  FOLLOW_UP,
  followUpEarlyClaim,
  localBundle,
  runCommand,
  TEST_RULE,
} from "../lib/build.mjs";
import { issueTemplate } from "../lib/factory.mjs";
import { TEMPLATE_PATH } from "../lib/init.mjs";
import { queryLog } from "../lib/log.mjs";

describe("the build session's test rule", () => {
  it("forbids loosening a test, and says updating an expectation is not loosening", () => {
    expect(TEST_RULE).toContain("Never loosen, skip or delete a test");
    expect(TEST_RULE).toContain("is not loosening it");
  });
});

describe("followUpEarlyClaim", () => {
  const early = {
    session_id: "s-1",
    claimedBeforeAgents: true,
    structured_output: { state: "RETRYABLE_FAILURE" },
  };
  const later = { session_id: "s-1", structured_output: { state: "PR_READY" } };

  /** A fake session turn that records its calls and resolves with `later`. */
  function fakeSession() {
    /** @type {[string, string | undefined][]} */
    const calls = [];
    /** @param {string} text @param {string} [resumeId] */
    const session = async (text, resumeId) => {
      calls.push([text, resumeId]);
      return later;
    };
    return { calls, session };
  }

  it("resumes the session once after an early claim and uses that turn's claim", async () => {
    const { calls, session } = fakeSession();
    /** @type {string[]} */
    const errs = [];
    const out = await followUpEarlyClaim({
      result: early,
      session,
      remaining: () => 3,
      err: (t) => errs.push(t),
      followedUp: false,
    });
    expect(calls).toEqual([[FOLLOW_UP, "s-1"]]);
    expect(FOLLOW_UP).toContain("Every background agent you started has finished");
    expect(out).toEqual({ result: later, followedUp: true });
    expect(out.result.structured_output.state).toBe("PR_READY");
    expect(errs.join("\n")).toContain("resuming it once");
  });

  it("gives a flagged repair turn the follow-up when the run has not had one", async () => {
    const { calls, session } = fakeSession();
    const out = await followUpEarlyClaim({
      result: { ...early, session_id: "s-2" },
      session,
      remaining: () => 1,
      err: () => {},
      followedUp: false,
    });
    expect(calls).toEqual([[FOLLOW_UP, "s-2"]]);
    expect(out.followedUp).toBe(true);
  });

  it("does not resume when the budget is spent, and keeps the early claim", async () => {
    const { calls, session } = fakeSession();
    /** @type {string[]} */
    const errs = [];
    const out = await followUpEarlyClaim({
      result: early,
      session,
      remaining: () => 0.04,
      err: (t) => errs.push(t),
      followedUp: false,
    });
    expect(calls).toEqual([]);
    expect(out).toEqual({ result: early, followedUp: false });
    expect(errs.join("\n")).toContain("no follow-up turn");
  });

  it("does not resume a claim given after the agents finished", async () => {
    const { calls, session } = fakeSession();
    const result = { session_id: "s-1", structured_output: { state: "RETRYABLE_FAILURE" } };
    const out = await followUpEarlyClaim({
      result,
      session,
      remaining: () => 3,
      err: () => {},
      followedUp: false,
    });
    expect(calls).toEqual([]);
    expect(out).toEqual({ result, followedUp: false });
  });

  it("does not resume a second time in a run", async () => {
    const { calls, session } = fakeSession();
    const out = await followUpEarlyClaim({
      result: early,
      session,
      remaining: () => 3,
      err: () => {},
      followedUp: true,
    });
    expect(calls).toEqual([]);
    expect(out).toEqual({ result: early, followedUp: true });
  });
});

describe("runCommand", () => {
  it("runs a command without blocking the event loop and resolves to its stdout", async () => {
    let fired = false;
    let firedFirst = false;
    setTimeout(() => {
      fired = true;
    }, 10);
    const running = runCommand("sh", ["-c", "sleep 1; echo ok"], process.cwd());
    expect(running).toBeInstanceOf(Promise);
    const stdout = await running.then((out) => {
      firedFirst = fired;
      return out;
    });
    expect(stdout).toBe("ok\n");
    expect(firedFirst).toBe(true);
  });
});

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

describe("build's action log", () => {
  /** @type {string} */
  let root;
  const cwd = process.cwd();
  const PATH = process.env.PATH;
  beforeEach(() => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), "zymase-build-log-")));
    mkdirSync(path.join(root, ".git"));
    writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({
        name: "fixture",
        packageManager: "pnpm@10.0.0",
        scripts: { lint: "biome check", typecheck: "tsc", test: "vitest run" },
      }),
    );
    mkdirSync(path.join(root, path.dirname(TEMPLATE_PATH)), { recursive: true });
    writeFileSync(path.join(root, TEMPLATE_PATH), issueTemplate());
    // A gh that knows the repository and a closed issue #12, which the run ends as NO_OP.
    const bin = path.join(root, "bin");
    mkdirSync(bin);
    const issue = { number: 12, title: "Closed", body: "", state: "CLOSED", labels: [], url: "u" };
    writeFileSync(path.join(root, "issue.json"), JSON.stringify(issue));
    writeFileSync(
      path.join(bin, "gh"),
      `#!/bin/sh\ncase "$1 $2" in\n  "repo view") echo '{"nameWithOwner":"o/r"}' ;;\n  "issue view") cat '${path.join(root, "issue.json")}' ;;\n  *) exit 1 ;;\nesac\n`,
    );
    chmodSync(path.join(bin, "gh"), 0o755);
    process.env.PATH = `${bin}${path.delimiter}${PATH}`;
    process.chdir(root);
  });
  afterEach(() => {
    process.env.PATH = PATH;
    process.chdir(cwd);
    rmSync(root, { recursive: true, force: true });
  });

  it("records build-started and build-finished with the state and run directory", async () => {
    /** @type {import("../lib/io.mjs").Io} */
    const io = {
      out: () => {},
      err: () => {},
      ask: async () => [],
      confirm: async () => false,
      interactive: false,
      onEvent: () => {},
      job: "7",
    };
    const passing = {
      gh: async (/** @type {string[]} */ args) =>
        args[0] === "repo" ? JSON.stringify({ nameWithOwner: "o/r" }) : "",
      which: (/** @type {string} */ name) => `/usr/local/bin/${name}`,
      sandbox: async () => {},
    };
    expect(await build(12, { budget: "1", repairs: 0 }, io, passing)).toBe(0);
    const entries = queryLog(root, { issue: 12 });
    expect(entries.map((e) => [e.action, e.via, e.job])).toEqual([
      ["build-finished", "ui", "7"],
      ["build-started", "ui", "7"],
    ]);
    const runDir = entries[1].details?.runDir;
    expect(String(runDir)).toMatch(/^\.factory\/runs\/12-/);
    expect(entries[0].details).toEqual({ state: "NO_OP", runDir, exit: 0 });
    expect(entries[0].bundle).toBe(entries[1].bundle);
  });
});
