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
 *
 * startForwarder() keeps the copy in sync from GitHub's webhook events: it
 * runs `gh webhook forward` (the cli/gh-webhook extension), which creates a
 * repository webhook and forwards its deliveries to `zymase ui`'s
 * POST /webhook/github, signed with a secret; lib/ui-server.mjs turns each
 * delivery into an upsert or a remove. When the forwarder fails, the copy's
 * syncError says why, and the copy goes on as before, without the sync.
 */
import { spawn as nodeSpawn } from "node:child_process";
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
  /** @type {string | undefined} */
  let syncError;
  /** @type {Set<() => void>} */
  const listeners = new Set();

  const snapshot = () =>
    JSON.stringify([issues, issuesError ?? null, prs, prsError ?? null, syncError ?? null]);
  const sync = () => (syncError === undefined ? {} : { syncError });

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
    /**
     * The open issues, as openIssues() lists them, why the last fetch failed,
     * and why the copy is not kept in sync with GitHub.
     */
    issues() {
      if (!fetched) cache.refresh();
      return { issues, ...(issuesError === undefined ? {} : { issuesError }), ...sync() };
    },
    /**
     * The factory/ PRs, as factoryPrs() lists them, why the last fetch failed,
     * and why the copy is not kept in sync with GitHub.
     */
    prs() {
      if (!fetched) cache.refresh();
      return { prs, ...(prsError === undefined ? {} : { prsError }), ...sync() };
    },
    /**
     * Records why the copy is not kept in sync with GitHub (the webhook
     * forwarder failed), or with undefined that it is.
     * @param {string | undefined} message
     */
    setSyncError(message) {
      changing(() => {
        syncError = message;
      });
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

/**
 * The `gh` arguments that forward the repository's issues and pull_request
 * webhook deliveries to `url`, signed with `secret`.
 * @param {{ repo: string, url: string, secret: string }} options
 */
export function forwarderArgs({ repo, url, secret }) {
  return [
    "webhook",
    "forward",
    `--repo=${repo}`,
    "--events=issues,pull_request",
    `--url=${url}`,
    `--secret=${secret}`,
  ];
}

/** What a failed forwarder's notice ends with: what it needs. */
const FORWARDER_NEEDS =
  "it needs the gh-webhook extension (install it with gh extension install cli/gh-webhook), " +
  "admin rights on the repository, and no other gh webhook forward running for it";

/**
 * Runs `gh webhook forward` for `repo` as a child process, delivering to
 * `url`. Once it starts, `github` is fetched again, so a change made before
 * the forwarder connected is not missed. If it fails to start or exits
 * before stop(), `github`'s syncError says why (with the last line of its
 * stderr), and the copy goes on without the sync. `spawn` is
 * node:child_process's, injectable for tests.
 * @param {{ github: ReturnType<typeof createGithubCache>, repo: string, url: string, secret: string, cwd?: string, spawn?: (command: string, args: string[], options: import("node:child_process").SpawnOptions) => import("node:child_process").ChildProcess }} options
 * @returns {{ stop: () => void }}
 */
export function startForwarder({ github, repo, url, secret, cwd, spawn = nodeSpawn }) {
  let stopped = false;
  let failed = false;
  let stderr = "";
  /** @param {string} why */
  const fail = (why) => {
    if (stopped || failed) return;
    failed = true;
    github.setSyncError(`not syncing with GitHub: ${why}; ${FORWARDER_NEEDS}`);
  };
  const lastLine = () =>
    stderr
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .at(-1);
  const child = spawn("gh", forwarderArgs({ repo, url, secret }), {
    ...(cwd === undefined ? {} : { cwd }),
    stdio: ["ignore", "ignore", "pipe"],
  });
  child.stderr?.on("data", (/** @type {Buffer | string} */ chunk) => {
    stderr = (stderr + chunk.toString()).slice(-4096);
  });
  child.on("spawn", () => {
    if (!stopped) github.refresh();
  });
  child.on("error", (e) => fail(`could not run gh webhook forward: ${e.message}`));
  child.on("exit", (code, signal) => {
    const how = code === null ? `was stopped by ${signal}` : `exited with code ${code}`;
    const line = lastLine();
    fail(`gh webhook forward ${how}${line ? `: ${line}` : ""}`);
  });
  return {
    stop() {
      if (stopped) return;
      stopped = true;
      child.kill();
    },
  };
}
