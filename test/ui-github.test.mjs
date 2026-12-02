// @ts-check
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { createGithubCache, startForwarder } from "../lib/ui-github.mjs";

const ISSUE = { number: 3, title: "An idea", labels: [], url: "https://github.com/o/r/issues/3" };
const PR = {
  number: 11,
  title: "Fix it",
  url: "https://github.com/o/r/pull/11",
  state: "OPEN",
  headRefName: "factory/3-fix-it",
};

/**
 * A gh stub answering from `state`, failing while `state.failing` is set.
 * @param {{ issues: any[], prs: any[], failing: boolean, calls: string[][] }} state
 */
function stubGh(state) {
  return (/** @type {string[]} */ ...args) => {
    state.calls.push(args);
    if (state.failing)
      throw Object.assign(new Error("Command failed: gh"), { stderr: "gh: not logged in\n" });
    if (args[0] === "repo") return JSON.stringify({ nameWithOwner: "o/r" });
    if (args[0] === "issue") return JSON.stringify(state.issues);
    if (args[0] === "pr") return JSON.stringify(state.prs);
    throw new Error(`unexpected gh ${args.join(" ")}`);
  };
}

describe("the zymase ui GitHub copy", () => {
  it("fetches at the first read, and not again until a refresh", () => {
    const state = { issues: [ISSUE], prs: [PR], failing: false, calls: [] };
    const cache = createGithubCache(stubGh(state));
    expect(state.calls).toEqual([]);
    expect(cache.issues()).toEqual({ issues: [ISSUE] });
    expect(cache.prs()).toEqual({ prs: [PR] });
    expect(state.calls.map((c) => c[0])).toEqual(["repo", "issue", "pr"]);
    cache.issues();
    expect(state.calls).toHaveLength(3);
    expect(cache.refresh()).toEqual({});
    expect(state.calls.map((c) => c[0])).toEqual(["repo", "issue", "pr", "issue", "pr"]);
  });

  it("keeps the old copy when a refresh fails, with the error", () => {
    const state = { issues: [ISSUE], prs: [PR], failing: false, calls: [] };
    const cache = createGithubCache(stubGh(state));
    cache.refresh();
    state.failing = true;
    state.issues = [];
    const errors = cache.refresh();
    expect(errors.issuesError).toBe("could not list the GitHub issues: gh: not logged in");
    expect(errors.prsError).toBe("could not list the GitHub pull requests: gh: not logged in");
    expect(cache.issues()).toEqual({ issues: [ISSUE], issuesError: errors.issuesError });
    expect(cache.prs()).toEqual({ prs: [PR], prsError: errors.prsError });
    state.failing = false;
    expect(cache.refresh()).toEqual({});
    expect(cache.issues()).toEqual({ issues: [] });
  });

  it("gives the errors and empty lists when the first fetch fails", () => {
    const state = { issues: [ISSUE], prs: [PR], failing: true, calls: [] };
    const cache = createGithubCache(stubGh(state));
    expect(cache.issues().issues).toEqual([]);
    expect(cache.issues().issuesError).toContain("not logged in");
    expect(cache.prs().prs).toEqual([]);
    expect(cache.prs().prsError).toContain("could not list the GitHub pull requests");
  });

  it("upserts and removes issues and PRs", () => {
    const state = { issues: [ISSUE], prs: [PR], failing: false, calls: [] };
    const cache = createGithubCache(stubGh(state));
    cache.refresh();
    const four = {
      number: 4,
      title: "Another",
      labels: [],
      url: "https://github.com/o/r/issues/4",
    };
    cache.upsertIssue(four);
    expect(cache.issues().issues).toEqual([four, ISSUE]);
    cache.upsertIssue({ ...ISSUE, title: "Renamed" });
    expect(cache.issues().issues).toEqual([four, { ...ISSUE, title: "Renamed" }]);
    cache.removeIssue(4);
    expect(cache.issues().issues).toEqual([{ ...ISSUE, title: "Renamed" }]);

    cache.upsertPr({ ...PR, number: 12, headRefName: "someone/feature" });
    expect(cache.prs().prs).toEqual([PR]);
    cache.upsertPr({ ...PR, state: "MERGED" });
    expect(cache.prs().prs).toEqual([{ ...PR, state: "MERGED" }]);
    const thirteen = { ...PR, number: 13, headRefName: "factory/4-another" };
    cache.upsertPr(thirteen);
    expect(cache.prs().prs).toEqual([thirteen, { ...PR, state: "MERGED" }]);
    expect(state.calls.filter((c) => c[0] === "issue")).toHaveLength(1);
  });

  it("tells the listeners of each change, and stops after unsubscribing", () => {
    const state = { issues: [ISSUE], prs: [PR], failing: false, calls: [] };
    const cache = createGithubCache(stubGh(state));
    let heard = 0;
    const unsubscribe = cache.onChange(() => heard++);
    cache.refresh();
    expect(heard).toBe(1);
    cache.refresh();
    expect(heard).toBe(1); // nothing changed
    cache.upsertIssue({ ...ISSUE, number: 5 });
    expect(heard).toBe(2);
    cache.removeIssue(5);
    expect(heard).toBe(3);
    cache.removeIssue(5);
    expect(heard).toBe(3);
    cache.upsertPr({ ...PR, state: "CLOSED" });
    expect(heard).toBe(4);
    cache.upsertPr({ ...PR, number: 20, headRefName: "main" });
    expect(heard).toBe(4);
    state.failing = true;
    cache.refresh();
    expect(heard).toBe(5); // the errors changed
    unsubscribe();
    cache.upsertIssue({ ...ISSUE, number: 6 });
    expect(heard).toBe(5);
  });
});

describe("the gh webhook forward child", () => {
  /** A stand-in for node:child_process's spawn, recording its calls. */
  function stubSpawn() {
    /** @type {{ command: string, args: string[], child: any }[]} */
    const spawned = [];
    const spawn = (/** @type {string} */ command, /** @type {string[]} */ args) => {
      const child = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        killed: false,
        kill() {
          child.killed = true;
          child.emit("close", null, "SIGTERM");
          return true;
        },
      });
      spawned.push({ command, args, child });
      return child;
    };
    return { spawned, spawn: /** @type {any} */ (spawn) };
  }
  const options = {
    repo: "o/r",
    url: "http://127.0.0.1:4747/webhook/github",
    secret: "s3cret",
  };
  const freshState = () => ({ issues: [ISSUE], prs: [PR], failing: false, calls: [] });

  it("runs gh webhook forward for the repo's issues and pull_request events", () => {
    const cache = createGithubCache(stubGh(freshState()));
    const { spawned, spawn } = stubSpawn();
    startForwarder({ ...options, cache, spawn });
    expect(spawned).toHaveLength(1);
    expect(spawned[0].command).toBe("gh");
    expect(spawned[0].args).toEqual([
      "webhook",
      "forward",
      "--repo=o/r",
      "--events=issues,pull_request",
      "--url=http://127.0.0.1:4747/webhook/github",
      "--secret=s3cret",
    ]);
  });

  it("fetches the copy again once the child has started", () => {
    const state = freshState();
    const cache = createGithubCache(stubGh(state));
    cache.refresh();
    const { spawned, spawn } = stubSpawn();
    startForwarder({ ...options, cache, spawn });
    expect(state.calls.filter((c) => c[0] === "issue")).toHaveLength(1);
    spawned[0].child.emit("spawn");
    expect(state.calls.filter((c) => c[0] === "issue")).toHaveLength(2);
    expect(state.calls.filter((c) => c[0] === "pr")).toHaveLength(2);
  });

  it("records a syncError, with stderr's last line, when the child exits non-zero", async () => {
    const cache = createGithubCache(stubGh(freshState()));
    let heard = 0;
    cache.onChange(() => heard++);
    const { spawned, spawn } = stubSpawn();
    startForwarder({ ...options, cache, spawn });
    const { child } = spawned[0];
    child.emit("spawn");
    const before = heard;
    child.stderr.write("starting\nunknown command webhook for gh\n");
    await new Promise((resolve) => setImmediate(resolve));
    child.emit("close", 1, null);
    expect(heard).toBe(before + 1);
    const { syncError } = cache.issues();
    expect(syncError).toContain("not syncing with GitHub");
    expect(syncError).toContain("exited with code 1: unknown command webhook for gh");
    expect(syncError).toContain("gh extension install cli/gh-webhook");
    expect(cache.prs().syncError).toBe(syncError);
    expect(cache.issues().issues).toEqual([ISSUE]);
  });

  it("records a syncError when gh cannot start, and none once stopped", () => {
    const cache = createGithubCache(stubGh(freshState()));
    const { spawned, spawn } = stubSpawn();
    startForwarder({ ...options, cache, spawn });
    spawned[0].child.emit("error", new Error("spawn gh ENOENT"));
    expect(cache.issues().syncError).toContain("could not start (spawn gh ENOENT)");

    const quiet = createGithubCache(stubGh(freshState()));
    const second = stubSpawn();
    const stop = startForwarder({ ...options, cache: quiet, spawn: second.spawn });
    stop();
    expect(second.spawned[0].child.killed).toBe(true);
    expect(quiet.issues().syncError).toBeUndefined();
  });
});
