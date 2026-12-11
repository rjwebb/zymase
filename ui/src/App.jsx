import { useCallback, useEffect, useRef, useState } from "react";
import { Archived } from "./Archived.jsx";
import { api, watchServer } from "./api.mjs";
import { anyDirty } from "./dirty.mjs";
import { ErrorNote } from "./ErrorNote.jsx";
import { sortJobs } from "./events.mjs";
import { JobView } from "./JobView.jsx";
import { failed, jobChanges, jobStatus, jobsHeading, notice, withJob } from "./jobs.mjs";
import { Merged } from "./Merged.jsx";
import { parseRoute, routeHash } from "./route.mjs";
import { pageTitle } from "./title.mjs";
import { BundleView, Work } from "./Work.jsx";

/** A job's command line, as it would be typed. */
export const jobLabel = (job) =>
  `${job.command} ${job.target.split("/").pop()}${job.comment ? ` "${job.comment}"` : ""}`;

const LEAVE = "A draft has edits you have not saved. Leave without saving them?";

const notifications = () => (typeof Notification === "undefined" ? null : Notification);

/**
 * "Notify me when a job waits or ends" (in the top bar while the browser has
 * not been asked) asks for notifications; after that, this
 * shows a desktop notification for each job that began waiting or ended,
 * while the tab is hidden or out of focus; clicking one opens the job.
 * @param {ReturnType<typeof jobChanges>} changes
 */
function notify(changes) {
  const N = notifications();
  if (N?.permission !== "granted" || !changes.length) return;
  if (!document.hidden && document.hasFocus()) return;
  for (const change of changes) {
    const { title, body } = notice(change, jobLabel(change.job));
    const n = new N(title, { body, tag: `zymase-${change.job.id}-${change.change}` });
    n.onclick = () => {
      window.focus();
      window.location.hash = routeHash({ screen: "job", id: change.job.id });
      n.close();
    };
  }
}

/**
 * The app: a bar across the top, with Bundles and the Jobs dropdown, and one
 * screen under it. The screen is the address bar's hash (route.mjs), so
 * reloads, Back and links keep it.
 *
 * The top bar holds `zymase`, the Bundles link (active on Bundles, a bundle's
 * view, Merged and Archived; the bar has no Merged or Archived link), the Jobs
 * button and, while the browser has not been asked, "Notify me when a job
 * waits or ends"; the `--watch` update notice and any error show on lines
 * under it. There is no side column: the screen under the bar takes the
 * page's full width.
 *
 * The page title (title.mjs) names the screen (`Bundles`, `Merged`,
 * `Archived`, a bundle's title, or a job's command line such as `zymase build
 * 12`) and the repository the server gives as `repo` in the `server` event of
 * `GET /api/server/events` (the checkout directory's name when gh cannot find
 * the repository).
 *
 * Under `zymase ui --watch`, the bar names the commit the server is waiting to
 * restart into (once no job runs or waits). When the server comes back with
 * new code open pages reload themselves, unless a draft has unsaved edits,
 * when they offer a Reload button instead. A restart empties the job list.
 */
export function App() {
  /** null until the first load */
  const [jobs, setJobs] = useState(null);
  const [view, setView] = useState(() => parseRoute(window.location.hash));
  const [error, setError] = useState("");
  const [permission, setPermission] = useState(() => notifications()?.permission ?? "denied");
  const previous = useRef(null);
  // The hash of the screen on show, to put back when a move away is cancelled.
  const shown = useRef(window.location.hash);
  // The update `zymase ui --watch` will restart into, and whether the server
  // has restarted under a page that could not reload (a draft had unsaved edits).
  const [update, setUpdate] = useState(null);
  const [restarted, setRestarted] = useState(false);
  const serverId = useRef(null);
  // The repository's name from the server (GitHub's owner/name, or the checkout directory's).
  const [repo, setRepo] = useState(null);
  // The open bundle's title, from BundleView, for the page title, with the key it is for.
  const [bundleTitle, setBundleTitle] = useState({ key: null, title: "" });
  // Whether the Jobs dropdown is open; Escape or a click outside it closes it.
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    const onPointer = (e) => {
      if (!menuRef.current?.contains(e.target)) setMenuOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [menuOpen]);

  useEffect(
    () =>
      watchServer((server) => {
        if (serverId.current === null) serverId.current = server.id;
        else if (server.id !== serverId.current) {
          // A new server, with new code: reload into it, unless that drops unsaved edits.
          if (!anyDirty()) {
            window.location.reload();
            return;
          }
          setRestarted(true);
        }
        setUpdate(server.update);
        setRepo(server.repo ?? null);
      }),
    [],
  );

  const navigate = useCallback((next, { replace = false } = {}) => {
    const hash = routeHash(next);
    if (replace) {
      window.history.replaceState(null, "", hash);
      shown.current = hash;
      setView(next);
    } else if (hash !== window.location.hash) window.location.hash = hash;
  }, []);

  useEffect(() => {
    const onHash = () => {
      if (window.location.hash === shown.current) return;
      if (anyDirty() && !window.confirm(LEAVE)) {
        window.history.pushState(null, "", shown.current);
        return;
      }
      shown.current = window.location.hash;
      setView(parseRoute(window.location.hash) ?? { screen: "bundles" });
    };
    const onUnload = (e) => {
      if (!anyDirty()) return;
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("hashchange", onHash);
    window.addEventListener("beforeunload", onUnload);
    return () => {
      window.removeEventListener("hashchange", onHash);
      window.removeEventListener("beforeunload", onUnload);
    };
  }, []);

  // How many jobs this page has started. A job list asked for before the
  // latest start may lack that job, so it is not shown: the next one is.
  const starts = useRef(0);

  const refresh = useCallback(() => {
    const asked = starts.current;
    api("/api/jobs")
      .then((list) => {
        if (asked !== starts.current) return;
        if (previous.current) notify(jobChanges(previous.current, list));
        previous.current = list;
        setJobs(list);
        setError("");
      })
      .catch((e) => setError(e.message));
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 1500);
    return () => clearInterval(timer);
  }, [refresh]);

  // With no screen in the address bar: a job waiting for you if there is one, else Bundles.
  useEffect(() => {
    if (view || (!jobs && !error)) return;
    const waitingJob = sortJobs(jobs ?? []).find((j) => j.state === "waiting");
    navigate(waitingJob ? { screen: "job", id: waitingJob.id } : { screen: "bundles" }, {
      replace: true,
    });
  }, [view, jobs, error, navigate]);

  const list = jobs ?? [];
  const waiting = list.filter((j) => j.state === "waiting").length;
  const bundleKey = view?.screen === "bundle" ? view.key : null;
  const onBundleTitle = useCallback(
    (title) => setBundleTitle({ key: bundleKey, title }),
    [bundleKey],
  );
  const shownJob = view?.screen === "job" ? list.find((j) => j.id === view.id) : undefined;
  let screen = "";
  if (view?.screen === "bundles") screen = "Bundles";
  else if (view?.screen === "merged") screen = "Merged";
  else if (view?.screen === "archived") screen = "Archived";
  else if (view?.screen === "job") screen = shownJob ? jobLabel(shownJob) : `job ${view.id}`;
  else if (view?.screen === "bundle")
    screen = (bundleTitle.key === view.key && bundleTitle.title) || view.key;
  useEffect(() => {
    document.title = pageTitle({ screen, repo, waiting });
  }, [screen, repo, waiting]);

  const startJob = async (spec) => {
    const job = await api("/api/jobs", { method: "POST", body: spec });
    // Show the job at once: the next job list can be a second or more away.
    starts.current += 1;
    if (previous.current) previous.current = withJob(previous.current, job);
    setJobs((list) => withJob(list ?? [], job));
    refresh();
    return job;
  };
  const clearFinished = () =>
    api("/api/jobs", { method: "DELETE" })
      .then(refresh)
      .catch((e) => setError(e.message));
  const askPermission = () =>
    notifications()
      ?.requestPermission()
      .then(setPermission)
      .catch(() => {});

  // Each job's id and state, so Bundles reloads the drafts and runs when a job waits or ends.
  const jobsVersion = list.map((j) => `${j.id}:${j.state}`).join(",");
  const finished = list.some((j) => j.state === "done");
  const now = Date.now();

  return (
    <div className="layout">
      <header className="topbar">
        <div className="topbar-row">
          <h1>zymase</h1>
          <nav className="nav">
            <a
              className={`button ${
                view && ["bundles", "bundle", "merged", "archived"].includes(view.screen)
                  ? "active"
                  : ""
              }`}
              href={routeHash({ screen: "bundles" })}
            >
              Bundles
            </a>
          </nav>
          <div className="jobs-menu" ref={menuRef}>
            {/* The Jobs button: `Jobs`, `(2 waiting)` when jobs wait for an answer, and
                what the jobs cost (`· $1.50`) when they cost anything (jobsHeading);
                amber while any job waits. It opens the job list under it: waiting jobs
                first and highlighted, then running, then finished (sortJobs), each with
                its command, target, state and time (`running 3m`, or `exit 0 · took 5m
                · 2m ago`); a build also shows its terminal state and cost; a failed job
                (non-zero exit, or a build at ESCALATE or RETRYABLE_FAILURE) has a red
                edge; the open job is highlighted; an empty list says "No jobs yet.".
                "Clear finished", there when any job has ended, removes ended jobs
                (DELETE /api/jobs). The list scrolls when longer than the window, and
                closes when a job is chosen (which opens it), on Escape, or on a click
                outside it. */}
            <button
              type="button"
              className={`jobs-trigger ${waiting ? "waiting" : ""}`}
              aria-expanded={menuOpen}
              aria-controls="jobs-popover"
              onClick={() => setMenuOpen((open) => !open)}
            >
              {jobsHeading(list)} <span aria-hidden="true">▾</span>
            </button>
            {menuOpen && (
              <div className="jobs-popover" id="jobs-popover">
                {finished && (
                  <div className="heading">
                    <button type="button" className="link small" onClick={clearFinished}>
                      Clear finished
                    </button>
                  </div>
                )}
                <ul className="jobs">
                  {sortJobs(list).map((job) => (
                    <li key={job.id}>
                      <a
                        href={routeHash({ screen: "job", id: job.id })}
                        onClick={() => setMenuOpen(false)}
                        className={`button job ${job.state} ${failed(job) ? "failed" : ""} ${
                          view?.screen === "job" && view.id === job.id ? "active" : ""
                        }`}
                      >
                        <span className="cmd">{jobLabel(job)}</span>
                        <span className="meta">
                          <span>{jobStatus(job, now)}</span>
                          {job.terminal && (
                            <span className={`state ${job.terminal}`}>{job.terminal}</span>
                          )}
                          {job.cost > 0 && <span> ${job.cost.toFixed(2)}</span>}
                        </span>
                      </a>
                    </li>
                  ))}
                  {jobs && !list.length && <li className="muted">No jobs yet.</li>}
                </ul>
              </div>
            )}
          </div>
          {permission === "default" && (
            <button type="button" className="link small" onClick={askPermission}>
              Notify me when a job waits or ends
            </button>
          )}
        </div>
        {restarted ? (
          <p className="update">
            zymase restarted with new code.{" "}
            <button type="button" className="link small" onClick={() => window.location.reload()}>
              Reload
            </button>{" "}
            once your draft is saved.
          </p>
        ) : (
          update && (
            <p className="update">
              <code>{update.commit}</code> {update.subject} is built. zymase restarts into it once
              no job is running or waiting{waiting ? "; answer the waiting ones" : ""}.
            </p>
          )
        )}
        <ErrorNote message={error} onDismiss={() => setError("")} />
      </header>
      <main className="main">
        {!view && <p className="muted">Loading…</p>}
        {view?.screen === "job" && (
          <JobView
            key={view.id}
            job={list.find((j) => j.id === view.id)}
            loaded={jobs !== null}
            id={view.id}
            onChanged={refresh}
            onStart={startJob}
          />
        )}
        {view?.screen === "bundles" && (
          <Work jobsVersion={jobsVersion} jobs={list} onStart={startJob} onJobsChanged={refresh} />
        )}
        {view?.screen === "merged" && <Merged jobsVersion={jobsVersion} />}
        {view?.screen === "archived" && <Archived jobsVersion={jobsVersion} />}
        {view?.screen === "bundle" && (
          <BundleView
            key={view.key}
            bundleKey={view.key}
            onTitle={onBundleTitle}
            onStart={startJob}
            jobsVersion={jobsVersion}
          />
        )}
      </main>
    </div>
  );
}
