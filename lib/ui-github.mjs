// @ts-check
/**
 * `zymase ui`'s copy of the repository's open issues and factory/ PRs, kept
 * in the server's memory only (never written to disk; it goes when the
 * server stops and is fetched again on each start), so a page load reads the
 * copy rather than running gh.
 *
 * The first read (the first request that needs it) starts fetching it, with
 * one `gh issue list` and one `gh pr list`, and gives the copy as it stands
 * (empty until the fetch lands, when the onChange() listeners hear of it), so
 * no request waits for gh; gh runs without blocking the event loop that
 * serves the other requests. refresh() fetches it again
 * (lib/ui-server.mjs calls it when a post or build job ends, and on "Refresh
 * from GitHub", POST /api/github/refresh), and so does startForwarder() each
 * time the forwarder has stayed up for 10 seconds. There is no timer. A
 * fetch replaces the issues (closed ones leave the open list) but merges the
 * PRs into the copy (mergePrs()): a PR the fetch lacks stays, a new one is
 * added, and for a PR in both the entry with the newer `updatedAt` wins (the
 * fetched one when the times are equal or either is missing), so a list that
 * lags a webhook delivery neither drops a just-opened PR nor brings back an
 * old state. The issues POST /api/bundles/archive closes leave it
 * (removeIssue()).
 * When gh fails the previous copy stays and the error is recorded, worded as
 * `zymase ui`'s routes word it. upsertIssue(), removeIssue() and upsertPr()
 * change single entries, for a sync that learns of one change at a time.
 * onChange() listeners hear of every refresh, upsert or remove that changes
 * the copy or its errors. lib/ui-server.mjs uses them to run the build queue
 * and to record each merged factory/ PR in the action log (recordMerges() in
 * lib/log.mjs, reading the copy through copiedPrs(), which never fetches),
 * at the time GitHub merged it: a merge delivered by the webhook, and, at
 * each fetch, any merged PR in the list not logged yet, such as one merged
 * while `zymase ui` was down.
 *
 * startForwarder() keeps the copy in sync: it runs `gh webhook forward` (the
 * cli/gh-webhook extension), which makes a repository webhook for the issues
 * and pull_request events and forwards its deliveries, signed with a secret,
 * to zymase ui's POST /webhook/github. When it cannot run or its connection
 * drops, the copy records why as `syncError` (which the Bundles screens show
 * as a notice), is kept only by the fetches above, and the forwarder is
 * started again after a wait.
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
 * The copy's PRs with a fetch's merged in, as fetchLists() merges them: a PR
 * the fetch lacks stays (PRs are never deleted on GitHub, and the list can
 * lag a delivery), a fetched PR not in the copy is added after the copy's,
 * in the fetched order, and for a PR in both (by number) the entry with the
 * newer `updatedAt` wins, the fetched one when the times are equal or either
 * is missing. The copy's order is kept, so a fetch that changes nothing
 * leaves the copy as it was.
 * @param {FactoryPr[]} copy
 * @param {FactoryPr[]} fetched
 * @returns {FactoryPr[]}
 */
function mergePrs(copy, fetched) {
  const byNumber = new Map(fetched.map((pr) => [pr.number, pr]));
  const merged = copy.map((old) => {
    const pr = byNumber.get(old.number);
    if (pr === undefined) return old;
    byNumber.delete(old.number);
    const keepOld =
      old.updatedAt !== undefined &&
      pr.updatedAt !== undefined &&
      Date.parse(old.updatedAt) > Date.parse(pr.updatedAt);
    return keepOld ? old : pr;
  });
  return [...merged, ...byNumber.values()];
}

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

  /** Whether a fetch has ended (it may have failed): until then the copy is empty. */
  let landed = false;

  // `landed` is in it, so the listeners always hear when the first fetch lands
  const snapshot = () =>
    JSON.stringify([landed, issues, issuesError ?? null, prs, prsError ?? null, syncError ?? null]);

  /** Tells the listeners when the copy or its errors differ from `before`, a snapshot(). */
  function tellIfChanged(/** @type {string} */ before) {
    if (snapshot() === before) return;
    for (const listener of [...listeners]) listener();
  }

  /**
   * Runs `change`, and tells the listeners when it changed the copy or its errors.
   * @param {() => void} change
   */
  function changing(change) {
    const before = snapshot();
    change();
    tellIfChanged(before);
  }

  /**
   * Awaits `change`, and tells the listeners when the copy or its errors
   * differ, once it is done, from what they were before it started.
   * @param {() => Promise<void>} change
   */
  async function changingAsync(change) {
    const before = snapshot();
    await change();
    tellIfChanged(before);
  }

  const errors = () => ({
    ...(issuesError === undefined ? {} : { issuesError }),
    ...(prsError === undefined ? {} : { prsError }),
  });

  /** One fetch of the issues and PRs, resolving with the errors. */
  async function fetchOnce() {
    await changingAsync(async () => {
      try {
        await fetchLists();
      } finally {
        landed = true;
      }
    });
    return errors();
  }

  /** Fetches the issues and PRs into the copy, recording why gh failed. */
  async function fetchLists() {
    if (repo === undefined) {
      try {
        repo = await ghRepoName(gh);
      } catch (e) {
        issuesError = `could not list the GitHub issues: ${ghFailure(e)}`;
        prsError = `could not list the GitHub pull requests: ${ghFailure(e)}`;
        return;
      }
    }
    try {
      issues = await openIssues(gh, repo);
      issuesError = undefined;
    } catch (e) {
      issuesError = `could not list the GitHub issues: ${ghFailure(e)}`;
    }
    try {
      prs = mergePrs(prs, await factoryPrs(gh, repo));
      prsError = undefined;
    } catch (e) {
      prsError = `could not list the GitHub pull requests: ${ghFailure(e)}`;
    }
  }

  /** @typedef {Promise<{ issuesError?: string, prsError?: string }>} Fetching */
  /** @type {Fetching | null} the fetch running now */
  let running = null;
  /** @type {Fetching | null} the fetch to run once `running` ends, shared by every call waiting for it */
  let next = null;

  /** Starts a fetch as `running`. */
  function start() {
    const fetching = fetchOnce().finally(() => {
      if (running === fetching) running = null;
    });
    running = fetching;
    return fetching;
  }

  const cache = {
    /**
     * Fetches the issues again, replacing them (openIssues(), one `gh issue
     * list`), and the PRs, merging them into the copy (factoryPrs(), one `gh
     * pr list`; mergePrs()), each run without blocking the event loop,
     * keeping the old copy of a list gh fails to give (none, if none was
     * fetched), and resolves with the errors. At most one fetch runs
     * at a time: a call made while one runs does not join it (it may have
     * started before the change the caller wants to see, such as a post's new
     * issue) but waits for it and then for one more fetch, shared by every
     * call made while the first ran, so a burst of calls runs gh at most twice.
     * @returns {Promise<{ issuesError?: string, prsError?: string }>}
     */
    refresh() {
      fetched = true;
      if (next) return next;
      if (!running) return start();
      const ignore = () => {};
      next = running.then(ignore, ignore).then(() => {
        next = null;
        return start();
      });
      return next;
    },
    /**
     * The open issues, as openIssues() lists them, why the last fetch failed,
     * and why the copy is not kept in sync with GitHub. It only reads the
     * copy: the first read starts the first fetch (refresh()) without waiting
     * for it, so it never holds up other requests, and gives the copy as it
     * stands, empty until that fetch lands; the onChange() listeners hear
     * when it does.
     */
    issues() {
      if (!fetched) cache.refresh().catch(() => {});
      return {
        issues,
        ...(issuesError === undefined ? {} : { issuesError }),
        ...(syncError === undefined ? {} : { syncError }),
      };
    },
    /**
     * The factory/ PRs, the copy that factoryPrs()'s lists and upsertPr()
     * are merged into, why the last fetch failed,
     * and why the copy is not kept in sync with GitHub. Like issues(), it only
     * reads the copy: the first read starts the first fetch without waiting
     * for it, and gives the copy as it stands, empty until that fetch lands.
     */
    prs() {
      if (!fetched) cache.refresh().catch(() => {});
      return {
        prs,
        ...(prsError === undefined ? {} : { prsError }),
        ...(syncError === undefined ? {} : { syncError }),
      };
    },
    /**
     * Whether a fetch has ended, as it had or had not worked: until then the
     * copy is empty rather than fetched, and the listeners hear when it
     * becomes true. It never fetches.
     */
    landed() {
      return landed;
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
     * The factory/ PRs in the copy as it is, without fetching it when it has
     * not been fetched yet (none then, but for those upserted): for a
     * listener, such as the one that records merges in the action log, that
     * must not run gh.
     * @returns {FactoryPr[]}
     */
    copiedPrs() {
      return prs;
    },
    /**
     * Adds a PR, or replaces the one with its number, keeping its
     * baseRefName (the branch it was opened against), createdAt, updatedAt
     * and mergedAt when given; one from a branch outside factory/ is left
     * out, as factoryPrs() leaves it out.
     * @param {FactoryPr} pr
     */
    upsertPr(pr) {
      if (!pr.headRefName?.startsWith("factory/")) return;
      const { number, title, url, state, headRefName, baseRefName, mergedAt } = pr;
      const entry = {
        number,
        title,
        url,
        state,
        headRefName,
        ...(baseRefName === undefined ? {} : { baseRefName }),
        ...timesOf(pr),
        ...(mergedAt === undefined ? {} : { mergedAt }),
      };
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
 * What `syncError` adds, for the operator to put right: the three things
 * keeping the copy in sync needs. `gh webhook forward` is the cli/gh-webhook
 * extension; creating the repository webhook takes admin rights; and GitHub
 * allows only one forwarder per repository at a time. startForwarder() adds
 * it only when the forwarder failed before staying up FORWARDER_STABLE_MS;
 * startUi() adds it when gh could not find the repository.
 */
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
 * How long the forwarder must stay up to count as connected (10 seconds):
 * then the copy is fetched again, syncError is cleared, and the retry wait
 * starts over.
 */
export const FORWARDER_STABLE_MS = 10_000;
/**
 * The first (1 second) and the longest (5 minutes) wait before the forwarder
 * is started again; it doubles after each failure in a row.
 */
export const FORWARDER_RETRY_MS = 1_000;
export const FORWARDER_RETRY_MAX_MS = 5 * 60_000;

/**
 * Runs `gh webhook forward --repo=<owner/name> --events=issues,pull_request
 * --url=<url> --secret=<secret>` for `repo`, which creates a repository
 * webhook and forwards its issues and pull_request deliveries to `url`
 * (zymase ui's http://127.0.0.1:<port>/webhook/github) signed with `secret`
 * (random, made at each server start). Each time it
 * has stayed up for FORWARDER_STABLE_MS, `github` is fetched again, so changes
 * made while it was not connected are not missed; a forwarder that fails at
 * once, as a missing extension or admin right makes it, fetches nothing, so its
 * retries are not a poll of GitHub. When it cannot start or exits by itself, gh's
 * error is recorded as `github`'s syncError and it is started again, after
 * a wait that doubles (from FORWARDER_RETRY_MS up to FORWARDER_RETRY_MAX_MS)
 * while it keeps failing: GitHub drops the forwarder's websocket now and
 * then (close 1006), and gh exits when it does. Once it has stayed up for
 * FORWARDER_STABLE_MS the syncError is cleared and the wait starts over.
 * FORWARDER_HINT is added only when it failed before that, as a missing
 * extension or admin right would make it. The notice reads `not syncing with
 * GitHub: <why>; trying again in <n>s[; <FORWARDER_HINT>]`. Without the
 * forwarder the server still works, fetching only at the first request,
 * after post and build jobs and on Refresh from GitHub. Returns stop(), which
 * ends it.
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
      // 1s, 2s, 4s, ... up to 5 minutes while it keeps failing; back to 1s
      // after a run that stayed up FORWARDER_STABLE_MS.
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
    // Up for FORWARDER_STABLE_MS: fetch the copy again, so nothing changed
    // while it was down is missed, and clear the notice.
    child.on("spawn", () => {
      if (stopped || done) return;
      timer = setTimeout(() => {
        timer = undefined;
        if (stopped || done) return;
        stable = true;
        github.refresh().catch(() => {});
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
