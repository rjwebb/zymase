// @ts-check
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createGithubCache,
  FORWARDER_RETRY_MAX_MS,
  FORWARDER_RETRY_MS,
  FORWARDER_STABLE_MS,
  startForwarder,
} from "../lib/ui-github.mjs";

const ISSUE = { number: 3, title: "An idea", labels: [], url: "https://github.com/o/r/issues/3" };
const PR = {
  number: 11,
  title: "Fix it",
  url: "https://github.com/o/r/pull/11",
  state: "OPEN",
  headRefName: "factory/3-fix-it",
  baseRefName: "main",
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

/**
 * Resolves the next time `cache` tells its listeners of a change.
 * @param {ReturnType<typeof createGithubCache>} cache
 * @returns {Promise<void>}
 */
function nextChange(cache) {
  return new Promise((resolve) => {
    const off = cache.onChange(() => {
      off();
      resolve();
    });
  });
}

describe("the zymase ui GitHub copy", () => {
  it("starts fetching at the first read, and not again until a refresh", async () => {
    const state = { issues: [ISSUE], prs: [PR], failing: false, calls: [] };
    const cache = createGithubCache(stubGh(state));
    expect(state.calls).toEqual([]);
    const landed = nextChange(cache);
    cache.issues();
    await landed;
    expect(cache.issues()).toEqual({ issues: [ISSUE] });
    expect(cache.prs()).toEqual({ prs: [PR] });
    expect(state.calls.map((c) => c[0])).toEqual(["repo", "issue", "pr"]);
    cache.issues();
    expect(state.calls).toHaveLength(3);
    expect(await cache.refresh()).toEqual({});
    expect(state.calls.map((c) => c[0])).toEqual(["repo", "issue", "pr", "issue", "pr"]);
  });

  it("gives the empty copy at once on the first read, and tells the listeners when the fetch lands", async () => {
    const state = { issues: [ISSUE], prs: [PR], failing: false, calls: [] };
    /** @type {() => void} */
    let release = () => {};
    const gate = new Promise((resolve) => {
      release = () => resolve(undefined);
    });
    const stub = stubGh(state);
    // gh answers only once released, as a slow gh would
    const cache = createGithubCache(async (...args) => {
      await gate;
      return stub(...args);
    });
    let heard = 0;
    cache.onChange(() => heard++);
    expect(cache.issues()).toEqual({ issues: [] });
    expect(cache.prs()).toEqual({ prs: [] });
    expect(heard).toBe(0);
    const landed = nextChange(cache);
    release();
    await landed;
    expect(heard).toBe(1);
    expect(cache.issues()).toEqual({ issues: [ISSUE] });
    expect(cache.prs()).toEqual({ prs: [PR] });
    expect(state.calls.map((c) => c[0])).toEqual(["repo", "issue", "pr"]);
  });

  it("runs one more fetch, shared, for the refreshes made while one runs", async () => {
    const state = { issues: [ISSUE], prs: [PR], failing: false, calls: [] };
    const cache = createGithubCache(stubGh(state));
    const first = cache.refresh();
    const posted = [{ ...ISSUE, title: "Posted while the first fetch ran" }];
    state.issues = posted;
    const second = cache.refresh();
    const third = cache.refresh();
    expect(third).toBe(second);
    expect(second).not.toBe(first);
    await Promise.all([first, second, third]);
    expect(state.calls.map((c) => c[0])).toEqual(["repo", "issue", "pr", "issue", "pr"]);
    expect(cache.issues().issues).toEqual(posted);
  });

  it("keeps the old copy when a refresh fails, with the error", async () => {
    const state = { issues: [ISSUE], prs: [PR], failing: false, calls: [] };
    const cache = createGithubCache(stubGh(state));
    await cache.refresh();
    state.failing = true;
    state.issues = [];
    const errors = await cache.refresh();
    expect(errors.issuesError).toBe("could not list the GitHub issues: gh: not logged in");
    expect(errors.prsError).toBe("could not list the GitHub pull requests: gh: not logged in");
    expect(cache.issues()).toEqual({ issues: [ISSUE], issuesError: errors.issuesError });
    expect(cache.prs()).toEqual({ prs: [PR], prsError: errors.prsError });
    state.failing = false;
    expect(await cache.refresh()).toEqual({});
    expect(cache.issues()).toEqual({ issues: [] });
  });

  it("gives the errors and empty lists when the first fetch fails", async () => {
    const state = { issues: [ISSUE], prs: [PR], failing: true, calls: [] };
    const cache = createGithubCache(stubGh(state));
    await cache.refresh();
    expect(cache.issues().issues).toEqual([]);
    expect(cache.issues().issuesError).toContain("not logged in");
    expect(cache.prs().prs).toEqual([]);
    expect(cache.prs().prsError).toContain("could not list the GitHub pull requests");
  });

  it("upserts and removes issues and PRs", async () => {
    const state = { issues: [ISSUE], prs: [PR], failing: false, calls: [] };
    const cache = createGithubCache(stubGh(state));
    await cache.refresh();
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

  it("keeps the branch each PR was opened against, from the fetch and through upserts", async () => {
    const state = { issues: [ISSUE], prs: [PR], failing: false, calls: [] };
    const cache = createGithubCache(stubGh(state));
    await cache.refresh();
    expect(cache.prs().prs[0].baseRefName).toBe("main");
    const prList = state.calls.find((c) => c[0] === "pr") ?? [];
    expect(prList[prList.indexOf("--json") + 1]).toContain("baseRefName");
    const stacked = {
      ...PR,
      number: 12,
      headRefName: "factory/4-on-top",
      baseRefName: "factory/3-fix-it",
    };
    cache.upsertPr(stacked);
    expect(cache.prs().prs).toEqual([stacked, PR]);
  });

  it("keeps the issues' and PRs' createdAt and updatedAt, from the fetch and through upserts", async () => {
    const times = { createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-02T00:00:00Z" };
    const state = {
      issues: [{ ...ISSUE, ...times }],
      prs: [{ ...PR, ...times }],
      failing: false,
      calls: [],
    };
    const cache = createGithubCache(stubGh(state));
    await cache.refresh();
    expect(cache.issues().issues[0]).toEqual({ ...ISSUE, ...times });
    expect(cache.prs().prs[0]).toEqual({ ...PR, ...times });
    const issueList = state.calls.find((c) => c[0] === "issue") ?? [];
    const prList = state.calls.find((c) => c[0] === "pr") ?? [];
    expect(issueList[issueList.indexOf("--json") + 1]).toContain("createdAt,updatedAt");
    expect(prList[prList.indexOf("--json") + 1]).toContain("createdAt,updatedAt");
    // the plain list, not GitHub's search, whose index lags a new PR
    expect(prList).not.toContain("--search");
    expect(prList[prList.indexOf("--state") + 1]).toBe("all");
    expect(prList[prList.indexOf("--limit") + 1]).toBe("200");

    const later = { createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-03T00:00:00Z" };
    cache.upsertIssue({ ...ISSUE, title: "Renamed", ...later });
    expect(cache.issues().issues).toEqual([{ ...ISSUE, title: "Renamed", ...later }]);
    cache.upsertPr({ ...PR, state: "MERGED", ...later });
    expect(cache.prs().prs).toEqual([{ ...PR, state: "MERGED", ...later }]);
    // without times, an upsert keeps none
    cache.upsertPr(PR);
    expect(cache.prs().prs).toEqual([PR]);
  });

  it("keeps a PR's mergedAt, from the fetch and through upserts, without fetching for the copy", async () => {
    const mergedAt = "2026-01-04T00:00:00Z";
    const state = {
      issues: [],
      prs: [
        { ...PR, state: "MERGED", mergedAt },
        { ...PR, number: 12, mergedAt: "" },
      ],
      failing: false,
      calls: [],
    };
    const cache = createGithubCache(stubGh(state));
    expect(cache.copiedPrs()).toEqual([]);
    expect(state.calls).toEqual([]);
    await cache.refresh();
    expect(cache.prs().prs).toEqual([
      { ...PR, state: "MERGED", mergedAt },
      { ...PR, number: 12 },
    ]);
    const prList = state.calls.find((c) => c[0] === "pr") ?? [];
    expect(prList[prList.indexOf("--json") + 1]).toContain("mergedAt");
    cache.upsertPr({ ...PR, number: 13, state: "MERGED", mergedAt });
    expect(cache.copiedPrs()[0]).toEqual({ ...PR, number: 13, state: "MERGED", mergedAt });
  });

  it("tells the listeners of each change, and stops after unsubscribing", async () => {
    const state = { issues: [ISSUE], prs: [PR], failing: false, calls: [] };
    const cache = createGithubCache(stubGh(state));
    let heard = 0;
    const unsubscribe = cache.onChange(() => heard++);
    await cache.refresh();
    expect(heard).toBe(1);
    await cache.refresh();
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
    await cache.refresh();
    expect(heard).toBe(5); // the errors changed
    unsubscribe();
    cache.upsertIssue({ ...ISSUE, number: 6 });
    expect(heard).toBe(5);
  });

  it("keeps a PR a fetch lacks, as one a delivery added before the list caught up", async () => {
    const state = { issues: [ISSUE], prs: [PR], failing: false, calls: [] };
    const cache = createGithubCache(stubGh(state));
    await cache.refresh();
    const twelve = { ...PR, number: 12, headRefName: "factory/4-another" };
    cache.upsertPr(twelve);
    await cache.refresh();
    expect(cache.prs().prs).toEqual([twelve, PR]);
  });

  it("keeps the newer of a PR's copied and fetched entries, by updatedAt", async () => {
    const state = { issues: [], prs: [], failing: false, calls: [] };
    const cache = createGithubCache(stubGh(state));
    await cache.refresh();
    const merged = { ...PR, state: "MERGED", updatedAt: "2026-01-03T00:00:00Z" };
    cache.upsertPr(merged);
    state.prs = [{ ...PR, updatedAt: "2026-01-02T00:00:00Z" }];
    await cache.refresh();
    expect(cache.prs().prs).toEqual([merged]);

    // an equal updatedAt: the fetched entry wins
    const sameTime = { ...PR, state: "CLOSED", updatedAt: "2026-01-03T00:00:00Z" };
    state.prs = [sameTime];
    await cache.refresh();
    expect(cache.prs().prs).toEqual([sameTime]);

    // a newer one wins
    const newer = { ...PR, state: "MERGED", updatedAt: "2026-01-04T00:00:00Z" };
    state.prs = [newer];
    await cache.refresh();
    expect(cache.prs().prs).toEqual([newer]);

    // either time missing: the fetched entry wins
    state.prs = [PR];
    await cache.refresh();
    expect(cache.prs().prs).toEqual([PR]);
  });

  it("does not tell the listeners of a fetch that gives the PRs the copy has", async () => {
    const thirteen = { ...PR, number: 13, headRefName: "factory/4-another" };
    const state = { issues: [ISSUE], prs: [thirteen, PR], failing: false, calls: [] };
    const cache = createGithubCache(stubGh(state));
    await cache.refresh();
    const twelve = { ...PR, number: 12, headRefName: "factory/5-more" };
    cache.upsertPr(twelve);
    let heard = 0;
    cache.onChange(() => heard++);
    state.prs = [PR, thirteen];
    await cache.refresh();
    expect(heard).toBe(0);
    expect(cache.prs().prs).toEqual([twelve, thirteen, PR]);
  });
});

describe("the gh webhook forwarder", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A spawn stub recording its calls, whose children are EventEmitters. */
  function stubSpawn() {
    /** @type {{ command: string, args: string[], child: any }[]} */
    const spawned = [];
    /** @type {import("../lib/ui-github.mjs").Spawn} */
    const spawn = (command, args) => {
      const child = Object.assign(new EventEmitter(), {
        stderr: new EventEmitter(),
        killed: /** @type {string | null} */ (null),
        kill(/** @type {string} */ signal) {
          child.killed = signal;
          child.emit("exit", null, signal);
        },
      });
      spawned.push({ command, args, child });
      return child;
    };
    return { spawned, spawn };
  }

  it("runs gh webhook forward with the repo, events, url and secret, and refreshes once it stays up", async () => {
    const state = { issues: [ISSUE], prs: [PR], failing: false, calls: [] };
    const github = createGithubCache(stubGh(state));
    const { spawned, spawn } = stubSpawn();
    startForwarder({
      github,
      repo: "o/r",
      url: "http://127.0.0.1:4747/webhook/github",
      secret: "s3cret",
      spawn,
    });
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
    expect(state.calls).toEqual([]);
    spawned[0].child.emit("spawn");
    expect(state.calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(FORWARDER_STABLE_MS);
    expect(state.calls.map((c) => c[0])).toEqual(["repo", "issue", "pr"]);
    expect(github.issues()).toEqual({ issues: [ISSUE] });
  });

  it("records syncError, and tells the listeners, when gh exits non-zero", () => {
    const state = { issues: [ISSUE], prs: [PR], failing: false, calls: [] };
    const github = createGithubCache(stubGh(state));
    let heard = 0;
    github.onChange(() => heard++);
    const { spawned, spawn } = stubSpawn();
    startForwarder({ github, repo: "o/r", url: "http://x/webhook/github", secret: "s", spawn });
    const { child } = spawned[0];
    child.emit("spawn");
    const before = heard;
    child.stderr.emit("data", Buffer.from("connecting\n"));
    child.stderr.emit("data", Buffer.from('unknown command "webhook" for "gh"\n'));
    child.emit("exit", 1, null);
    expect(heard).toBe(before + 1);
    const { syncError } = github.issues();
    expect(syncError).toContain("not syncing with GitHub");
    expect(syncError).toContain('exited with code 1: unknown command "webhook" for "gh"');
    expect(syncError).toContain("gh extension install cli/gh-webhook");
    expect(github.prs().syncError).toBe(syncError);
  });

  it("records gh's Error: line, not the usage gh prints after it", () => {
    const state = { issues: [], prs: [], failing: false, calls: [] };
    const github = createGithubCache(stubGh(state));
    const { spawned, spawn } = stubSpawn();
    startForwarder({ github, repo: "o/r", url: "http://x/webhook/github", secret: "s", spawn });
    const { child } = spawned[0];
    child.stderr.emit(
      "data",
      Buffer.from(
        "Error: error creating webhook: HTTP 404\nUsage:\n  forward --events=<types>\n\nFlags:\n" +
          "  -U, --url string   Address of the local server to receive events.\n",
      ),
    );
    child.emit("exit", 1, null);
    expect(github.issues().syncError).toContain(
      "exited with code 1: error creating webhook: HTTP 404;",
    );
  });

  it("records syncError when gh cannot be run", () => {
    const state = { issues: [], prs: [], failing: false, calls: [] };
    const github = createGithubCache(stubGh(state));
    const { spawned, spawn } = stubSpawn();
    startForwarder({ github, repo: "o/r", url: "http://x/webhook/github", secret: "s", spawn });
    spawned[0].child.emit("error", new Error("spawn gh ENOENT"));
    expect(github.issues().syncError).toContain(
      "could not run gh webhook forward: spawn gh ENOENT",
    );
  });

  it("stops the child on stop(), recording no error", () => {
    const state = { issues: [], prs: [], failing: false, calls: [] };
    const github = createGithubCache(stubGh(state));
    const { spawned, spawn } = stubSpawn();
    const forwarder = startForwarder({
      github,
      repo: "o/r",
      url: "http://x/webhook/github",
      secret: "s",
      spawn,
    });
    forwarder.stop();
    expect(spawned[0].child.killed).toBe("SIGTERM");
    expect(github.issues().syncError).toBeUndefined();
  });

  it("starts gh again after its connection drops, and clears syncError once it stays up", async () => {
    const state = { issues: [ISSUE], prs: [PR], failing: false, calls: [] };
    const github = createGithubCache(stubGh(state));
    const { spawned, spawn } = stubSpawn();
    startForwarder({ github, repo: "o/r", url: "http://x/webhook/github", secret: "s", spawn });
    spawned[0].child.emit("spawn");
    await vi.advanceTimersByTimeAsync(FORWARDER_STABLE_MS);
    expect(github.issues().syncError).toBeUndefined();
    spawned[0].child.stderr.emit(
      "data",
      "error receiving json event: websocket: close 1006 (abnormal closure): unexpected EOF\n",
    );
    spawned[0].child.emit("exit", 1, null);
    const { syncError } = github.issues();
    expect(syncError).toContain("close 1006");
    expect(syncError).toContain("trying again in 1s");
    expect(syncError).not.toContain("gh extension install");
    vi.advanceTimersByTime(FORWARDER_RETRY_MS);
    expect(spawned).toHaveLength(2);
    expect(spawned[1].args).toEqual(spawned[0].args);
    const fetches = state.calls.length;
    spawned[1].child.emit("spawn");
    expect(github.issues().syncError).toBe(syncError);
    await vi.advanceTimersByTimeAsync(FORWARDER_STABLE_MS);
    expect(state.calls.length).toBeGreaterThan(fetches);
    expect(github.issues().syncError).toBeUndefined();
  });

  it("fetches nothing while gh starts and exits at once, as with no gh-webhook extension", () => {
    const state = { issues: [], prs: [], failing: false, calls: [] };
    const github = createGithubCache(stubGh(state));
    const { spawned, spawn } = stubSpawn();
    startForwarder({ github, repo: "o/r", url: "http://x/webhook/github", secret: "s", spawn });
    for (let i = 0; i < 5; i++) {
      spawned[i].child.emit("spawn");
      spawned[i].child.emit("exit", 1, null);
      vi.advanceTimersByTime(FORWARDER_RETRY_MAX_MS);
    }
    expect(spawned.length).toBeGreaterThan(5);
    expect(state.calls).toEqual([]);
  });

  it("waits longer each time gh fails at once, up to a limit", () => {
    const state = { issues: [], prs: [], failing: false, calls: [] };
    const github = createGithubCache(stubGh(state));
    const { spawned, spawn } = stubSpawn();
    startForwarder({ github, repo: "o/r", url: "http://x/webhook/github", secret: "s", spawn });
    const waits = [];
    for (let i = 0; i < 12; i++) {
      spawned[i].child.emit("exit", 1, null);
      waits.push(github.issues().syncError?.match(/trying again in (\d+)s/)?.[1]);
      vi.advanceTimersByTime(FORWARDER_RETRY_MAX_MS);
    }
    expect(waits.slice(0, 4)).toEqual(["1", "2", "4", "8"]);
    expect(waits.at(-1)).toBe(String(FORWARDER_RETRY_MAX_MS / 1000));
    expect(github.issues().syncError).toContain("gh extension install cli/gh-webhook");
  });

  it("starts gh no more once stopped", () => {
    const state = { issues: [], prs: [], failing: false, calls: [] };
    const github = createGithubCache(stubGh(state));
    const { spawned, spawn } = stubSpawn();
    const forwarder = startForwarder({
      github,
      repo: "o/r",
      url: "http://x/webhook/github",
      secret: "s",
      spawn,
    });
    spawned[0].child.emit("exit", 1, null);
    forwarder.stop();
    vi.advanceTimersByTime(FORWARDER_RETRY_MAX_MS);
    expect(spawned).toHaveLength(1);
  });
});
