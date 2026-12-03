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
 * startForwarder() keeps the copy in sync: it runs `gh webhook forward` (the
 * cli/gh-webhook extension), which makes a repository webhook for the issues
 * and pull_request events and forwards its deliveries, signed with a secret,
 * to zymase ui's POST /webhook/github. When it cannot run, the copy records
 * why as `syncError` and is kept only by the fetches above.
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
      return {
        issues,
        ...(issuesError === undefined ? {} : { issuesError }),
        ...(syncError === undefined ? {} : { syncError }),
      };
    },
    /**
     * The factory/ PRs, as factoryPrs() lists them, why the last fetch failed,
     * and why the copy is not kept in sync with GitHub.
     */
    prs() {
      if (!fetched) cache.refresh();
      return {
        prs,
        ...(prsError === undefined ? {} : { prsError }),
        ...(syncError === undefined ? {} : { syncError }),
      };
    },
    /**
     * Records why the copy is not kept in sync with GitHub (the webhook
     * forwarder failed), or clears it with undefined.
     * @param {string | undefined} error
     */
    setSyncError(error) {
      changing(() => {
        syncError = error;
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

/** What `syncError` adds, for the operator to put right. */
export const FORWARDER_HINT =
  "gh webhook forward needs the gh-webhook extension (install it with gh extension install " +
  "cli/gh-webhook), admin rights on the repository, and no other forwarder running for it";

/**
 * @typedef {{
 *   on(event: string, listener: (...args: any[]) => void): unknown,
 *   stderr: { on(event: "data", listener: (chunk: Buffer | string) => void): unknown } | null,
 *   kill(signal?: NodeJS.Signals): unknown,
 * }} ForwarderChild  the part of a ChildProcess startForwarder uses
 * @typedef {(command: string, args: string[], options: { stdio: ["ignore", "ignore", "pipe"] }) => ForwarderChild} Spawn
 */

/**
 * Runs `gh webhook forward` for `repo` (`owner/name`), forwarding its issues
 * and pull_request deliveries to `url` signed with `secret`. Once it has
 * started, `github` is fetched again, so changes made before it connected
 * are not missed. When it cannot start or exits by itself, its stderr's last
 * line is recorded as `github`'s syncError. Returns stop(), which ends it.
 * @param {{ github: ReturnType<typeof createGithubCache>, repo: string, url: string, secret: string, spawn?: Spawn }} options
 */
export function startForwarder({ github, repo, url, secret, spawn = nodeSpawn }) {
  const args = [
    "webhook",
    "forward",
    `--repo=${repo}`,
    "--events=issues,pull_request",
    `--url=${url}`,
    `--secret=${secret}`,
  ];
  let stopped = false;
  let failed = false;
  let stderr = "";
  /** @param {string} why */
  const fail = (why) => {
    if (stopped || failed) return;
    failed = true;
    github.setSyncError(`not syncing with GitHub: ${why}; ${FORWARDER_HINT}`);
  };
  // What went wrong: gh's last "Error: ..." line, since gh prints the
  // command's usage after it; else stderr's last line.
  const lastLine = () => {
    const lines = stderr
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    const error = lines.filter((l) => /^error:/i.test(l)).at(-1);
    return error ? error.replace(/^error:\s*/i, "") : lines.at(-1);
  };
  /** @type {ForwarderChild} */
  let child;
  try {
    child = spawn("gh", args, { stdio: ["ignore", "ignore", "pipe"] });
  } catch (e) {
    fail(`could not run gh webhook forward: ${e instanceof Error ? e.message : e}`);
    return { stop() {} };
  }
  child.stderr?.on("data", (chunk) => {
    stderr = (stderr + String(chunk)).slice(-4096);
  });
  child.on("spawn", () => {
    if (!stopped) github.refresh();
  });
  child.on("error", (/** @type {Error} */ e) =>
    fail(`could not run gh webhook forward: ${e.message}`),
  );
  child.on("exit", (/** @type {number | null} */ code, /** @type {string | null} */ signal) => {
    const how = code === null ? `was stopped by ${signal}` : `exited with code ${code}`;
    const line = lastLine();
    fail(`gh webhook forward ${how}${line ? `: ${line}` : ""}`);
  });
  return {
    /** Ends the forwarder, recording no error. */
    stop() {
      if (stopped) return;
      stopped = true;
      child.kill("SIGTERM");
    },
  };
}
