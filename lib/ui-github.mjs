// @ts-check
/**
 * `zymase ui`'s copy of the repository's open issues and factory/ PRs, kept
 * in the server's memory only (never written to disk, fetched again on each
 * start), so a page load reads the copy rather than running gh.
 *
 * The open issues and the factory/ PRs are not fetched on each page load.
 * The first read fetches them, with one `gh issue list` and one `gh pr list`
 * (up to 200); refresh() fetches them again (lib/ui-server.mjs calls it when
 * a post or build job ends, and on "Refresh from GitHub", POST
 * /api/github/refresh), with no timer. The issues an archive closes (POST
 * /api/bundles/archive) leave it, through removeIssue(). When gh fails the
 * copy keeps the lists it last had and records the error, worded as
 * `zymase ui`'s routes word it. The Bundles board and a bundle's view listen
 * on GET /api/github/events while open and reload each time the copy changes. upsertIssue(), removeIssue() and upsertPr()
 * change single entries, for a sync that learns of one change at a time.
 * onChange() listeners hear of every refresh, upsert or remove that changes
 * the copy or its errors.
 *
 * startForwarder() keeps the copy in sync: it runs `gh webhook forward` (the
 * cli/gh-webhook extension), which makes a repository webhook for the issues
 * and pull_request events and forwards its deliveries, signed with a secret,
 * to zymase ui's POST /webhook/github. When it cannot run or its connection
 * drops, the copy records why as `syncError`, is kept only by the fetches
 * above, and the forwarder is started again after a wait.
 *
 * Once listening, `zymase ui` (startUi() in lib/ui-server.mjs) runs
 *
 *   gh webhook forward --repo=<owner/name> --events=issues,pull_request
 *     --url=http://127.0.0.1:<port>/webhook/github --secret=<random>
 *
 * and fetches the copy again once it has started. An issue opened, edited,
 * relabelled, reopened, closed or deleted on GitHub, or a factory/ PR
 * opened, merged or closed, then shows on open pages without a reload. This
 * needs (FORWARDER_HINT): the gh-webhook extension (`gh extension install
 * cli/gh-webhook`); admin rights on the repository, to create the webhook;
 * and no other `gh webhook forward` running for the repository, as GitHub
 * allows only one at a time. Without them the server works as above,
 * fetching only at the first request, after post and build jobs and on
 * "Refresh from GitHub", and the Bundles screens show a notice saying why it
 * is not syncing (`syncError`).
 */
import { spawn as nodeSpawn } from "node:child_process";
import { factoryPrs, ghFailure, ghRepoName, openIssues } from "./packet-command.mjs";

/**
 * @typedef {import("./packet.mjs").ListedIssue} ListedIssue
 * @typedef {import("./packet-command.mjs").FactoryPr} FactoryPr
 */

/**
 * The `createdAt` and `updatedAt` of an issue or PR, each only when given.
 * @param {{ createdAt?: string, updatedAt?: string }} item
 */
const timesOf = ({ createdAt, updatedAt }) => ({
  ...(createdAt === undefined ? {} : { createdAt }),
  ...(updatedAt === undefined ? {} : { updatedAt }),
});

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
     * Adds an open issue, or replaces the one with its number, keeping its
     * createdAt and updatedAt when given.
     * @param {ListedIssue} issue
     */
    upsertIssue(issue) {
      const { number, title, labels, url } = issue;
      const entry = { number, title, labels, url, ...timesOf(issue) };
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
     * Adds a PR, or replaces the one with its number, keeping its createdAt
     * and updatedAt when given; one from a branch outside factory/ is left
     * out, as factoryPrs() leaves it out.
     * @param {FactoryPr} pr
     */
    upsertPr(pr) {
      if (!pr.headRefName?.startsWith("factory/")) return;
      const { number, title, url, state, headRefName } = pr;
      const entry = { number, title, url, state, headRefName, ...timesOf(pr) };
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

/** How long the forwarder must stay up to count as connected. */
export const FORWARDER_STABLE_MS = 10_000;
/** The first and the longest wait before the forwarder is started again. */
export const FORWARDER_RETRY_MS = 1_000;
export const FORWARDER_RETRY_MAX_MS = 5 * 60_000;

/**
 * Runs `gh webhook forward` for `repo` (`owner/name`), forwarding its issues
 * and pull_request deliveries to `url` signed with `secret`. Each time it
 * starts, `github` is fetched again, so changes made while it was not
 * connected are not missed. When it cannot start or exits by itself, gh's
 * error is recorded as `github`'s syncError and it is started again, after
 * a wait that doubles (from FORWARDER_RETRY_MS up to FORWARDER_RETRY_MAX_MS)
 * while it keeps failing: 1 second, then twice as long after each failure in
 * a row, up to 5 minutes. GitHub drops the forwarder's websocket now and
 * then (`websocket: close 1006 (abnormal closure)`), and gh exits when it
 * does. Once it has stayed up for FORWARDER_STABLE_MS (10 seconds) the
 * syncError, the screens' notice, is cleared and the wait starts over.
 * FORWARDER_HINT, naming the three needs, is added only when it failed
 * before that, as a missing extension or admin right would make it. Returns stop(), which ends it.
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
  let retryMs = FORWARDER_RETRY_MS;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  /** @type {ForwarderChild | undefined} */
  let current;

  function run() {
    timer = undefined;
    if (stopped) return;
    let done = false;
    let stable = false;
    let stderr = "";
    /** @param {string} why */
    const fail = (why) => {
      if (stopped || done) return;
      done = true;
      current = undefined;
      if (timer !== undefined) clearTimeout(timer);
      if (stable) retryMs = FORWARDER_RETRY_MS;
      const wait = retryMs;
      retryMs = Math.min(retryMs * 2, FORWARDER_RETRY_MAX_MS);
      const seconds = Math.ceil(wait / 1000);
      github.setSyncError(
        `not syncing with GitHub: ${why}; trying again in ${seconds}s` +
          (stable ? "" : `; ${FORWARDER_HINT}`),
      );
      timer = setTimeout(run, wait);
      timer.unref?.();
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
      return;
    }
    current = child;
    child.stderr?.on("data", (chunk) => {
      stderr = (stderr + String(chunk)).slice(-4096);
    });
    child.on("spawn", () => {
      if (stopped || done) return;
      github.refresh();
      timer = setTimeout(() => {
        timer = undefined;
        if (stopped || done) return;
        stable = true;
        github.setSyncError(undefined);
      }, FORWARDER_STABLE_MS);
      timer.unref?.();
    });
    child.on("error", (/** @type {Error} */ e) =>
      fail(`could not run gh webhook forward: ${e.message}`),
    );
    child.on("exit", (/** @type {number | null} */ code, /** @type {string | null} */ signal) => {
      const how = code === null ? `was stopped by ${signal}` : `exited with code ${code}`;
      const line = lastLine();
      fail(`gh webhook forward ${how}${line ? `: ${line}` : ""}`);
    });
  }

  run();
  return {
    /** Ends the forwarder, recording no error and starting it no more. */
    stop() {
      if (stopped) return;
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
      current?.kill("SIGTERM");
    },
  };
}
