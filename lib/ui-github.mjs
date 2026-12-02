// @ts-check
/**
 * `zymase ui`'s copy of the repository's open issues and factory/ PRs, kept
 * in the server's memory only (never written to disk, fetched again on each
 * start), so a page load reads the copy rather than running gh.
 *
 * The first read fetches it; refresh() fetches it again (lib/ui-server.mjs
 * calls it when a post or build job ends, and on POST /api/github/refresh).
 * When gh fails the previous copy stays and the error is recorded, worded as
 * `zymase ui`'s routes word it. upsertIssue(), removeIssue() and upsertPr()
 * change single entries, for a sync that learns of one change at a time.
 * onChange() listeners hear of every refresh, upsert or remove that changes
 * the copy or its errors.
 */
import { factoryPrs, ghFailure, ghRepoName, openIssues } from "./packet-command.mjs";

/**
 * @typedef {import("./packet.mjs").ListedIssue} ListedIssue
 * @typedef {import("./packet-command.mjs").FactoryPr} FactoryPr
 */

/**
 * A cache of the GitHub lists `gh` gives.
 * @param {import("./packet-command.mjs").Gh} gh
 */
export function createGithubCache(gh) {
  /** @type {string | undefined} */
  let repo;
  let fetched = false;
  /** @type {ListedIssue[]} */
  let issues = [];
  /** @type {string | undefined} */
  let issuesError;
  /** @type {FactoryPr[]} */
  let prs = [];
  /** @type {string | undefined} */
  let prsError;
  /** @type {Set<() => void>} */
  const listeners = new Set();

  const snapshot = () => JSON.stringify([issues, issuesError ?? null, prs, prsError ?? null]);

  /**
   * Runs `change`, and tells the listeners when it changed the copy or its errors.
   * @param {() => void} change
   */
  function changing(change) {
    const before = snapshot();
    change();
    if (snapshot() === before) return;
    for (const listener of [...listeners]) listener();
  }

  const errors = () => ({
    ...(issuesError === undefined ? {} : { issuesError }),
    ...(prsError === undefined ? {} : { prsError }),
  });

  const cache = {
    /**
     * Fetches the issues and PRs again, keeping the old copy of a list gh
     * fails to give, and returns the errors.
     * @returns {{ issuesError?: string, prsError?: string }}
     */
    refresh() {
      fetched = true;
      changing(() => {
        if (repo === undefined) {
          try {
            repo = ghRepoName(gh);
          } catch (e) {
            issuesError = `could not list the GitHub issues: ${ghFailure(e)}`;
            prsError = `could not list the GitHub pull requests: ${ghFailure(e)}`;
            return;
          }
        }
        try {
          issues = openIssues(gh, repo);
          issuesError = undefined;
        } catch (e) {
          issuesError = `could not list the GitHub issues: ${ghFailure(e)}`;
        }
        try {
          prs = factoryPrs(gh, repo);
          prsError = undefined;
        } catch (e) {
          prsError = `could not list the GitHub pull requests: ${ghFailure(e)}`;
        }
      });
      return errors();
    },
    /** The open issues, as openIssues() lists them, and why the last fetch failed. */
    issues() {
      if (!fetched) cache.refresh();
      return { issues, ...(issuesError === undefined ? {} : { issuesError }) };
    },
    /** The factory/ PRs, as factoryPrs() lists them, and why the last fetch failed. */
    prs() {
      if (!fetched) cache.refresh();
      return { prs, ...(prsError === undefined ? {} : { prsError }) };
    },
    /**
     * Adds an open issue, or replaces the one with its number.
     * @param {ListedIssue} issue
     */
    upsertIssue(issue) {
      const { number, title, labels, url } = issue;
      const entry = { number, title, labels, url };
      changing(() => {
        const i = issues.findIndex((x) => x.number === number);
        issues = i < 0 ? [entry, ...issues] : issues.map((x, j) => (j === i ? entry : x));
      });
    },
    /**
     * Removes the issue with this number (closed, say).
     * @param {number} number
     */
    removeIssue(number) {
      changing(() => {
        issues = issues.filter((x) => x.number !== number);
      });
    },
    /**
     * Adds a PR, or replaces the one with its number; one from a branch
     * outside factory/ is left out, as factoryPrs() leaves it out.
     * @param {FactoryPr} pr
     */
    upsertPr(pr) {
      if (!pr.headRefName?.startsWith("factory/")) return;
      const { number, title, url, state, headRefName } = pr;
      const entry = { number, title, url, state, headRefName };
      changing(() => {
        const i = prs.findIndex((x) => x.number === number);
        prs = i < 0 ? [entry, ...prs] : prs.map((x, j) => (j === i ? entry : x));
      });
    },
    /**
     * Calls `listener` after each change to the copy or its errors.
     * @param {() => void} listener
     * @returns {() => void} unsubscribes it
     */
    onChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return cache;
}
