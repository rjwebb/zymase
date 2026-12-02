// @ts-check
import { describe, expect, it } from "vitest";
import { createGithubCache } from "../lib/ui-github.mjs";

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
