import { useCallback, useEffect, useState } from "react";
import { api, hasToken } from "./api.mjs";
import { sortJobs } from "./events.mjs";
import { Ideas } from "./Ideas.jsx";
import { JobView } from "./JobView.jsx";
import { NewJob } from "./NewJob.jsx";
import { Work } from "./Work.jsx";

/** A job's command line, as it would be typed. */
export const jobLabel = (job) =>
  `${job.command} ${job.target.split("/").pop()}${job.comment ? ` "${job.comment}"` : ""}`;

/** The app: the job list in a sidebar, and one screen beside it. */
export function App() {
  const [jobs, setJobs] = useState([]);
  /** @type {[{ screen: string, id?: string, preset?: any, key?: string }, Function]} */
  const [view, setView] = useState({ screen: "new" });
  const [error, setError] = useState("");

  const refresh = useCallback(() => {
    api("/api/jobs")
      .then((list) => {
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

  const waiting = jobs.filter((j) => j.state === "waiting").length;
  useEffect(() => {
    document.title = waiting ? `(${waiting}) zymase: waiting for you` : "zymase";
  }, [waiting]);

  const started = (job) => {
    refresh();
    setView({ screen: "job", id: job.id });
  };
  const startJob = async (spec) => {
    const job = await api("/api/jobs", { method: "POST", body: spec });
    started(job);
    return job;
  };

  if (!hasToken())
    return (
      <main className="empty">
        <h1>zymase</h1>
        <p>
          Open the URL <code>zymase ui</code> printed, with its <code>?token=</code>.
        </p>
      </main>
    );

  return (
    <div className="layout">
      <nav className="sidebar">
        <h1>zymase</h1>
        <div className="nav">
          {[
            ["new", "New job"],
            ["ideas", "Ideas"],
            ["work", "Work"],
          ].map(([screen, label]) => (
            <button
              type="button"
              key={screen}
              className={view.screen === screen ? "active" : ""}
              onClick={() => setView({ screen })}
            >
              {label}
            </button>
          ))}
        </div>
        {error && <p className="error">{error}</p>}
        <h2>Jobs{waiting ? ` (${waiting} waiting)` : ""}</h2>
        <ul className="jobs">
          {sortJobs(jobs).map((job) => (
            <li key={job.id}>
              <button
                type="button"
                className={`job ${job.state} ${view.id === job.id ? "active" : ""}`}
                onClick={() => setView({ screen: "job", id: job.id })}
              >
                <span className="cmd">{jobLabel(job)}</span>
                <span className="meta">
                  {job.state === "waiting"
                    ? "waiting for you"
                    : job.state === "running"
                      ? "running"
                      : `exit ${job.exitCode}`}
                  {job.terminal && <span className={`state ${job.terminal}`}>{job.terminal}</span>}
                  {job.cost > 0 && <span> ${job.cost.toFixed(2)}</span>}
                </span>
              </button>
            </li>
          ))}
          {!jobs.length && <li className="muted">No jobs yet.</li>}
        </ul>
      </nav>
      <main className="main">
        {view.screen === "job" && view.id && (
          <JobView
            key={view.id}
            job={jobs.find((j) => j.id === view.id)}
            id={view.id}
            onAnswered={refresh}
          />
        )}
        {view.screen === "new" && (
          <NewJob
            key={JSON.stringify(view.preset ?? null)}
            preset={view.preset}
            onStart={startJob}
          />
        )}
        {view.screen === "ideas" && (
          <Ideas onStart={startJob} onOpenWork={(key) => setView({ screen: "work", key })} />
        )}
        {view.screen === "work" && (
          <Work
            key={view.key ?? ""}
            initialKey={view.key}
            onStart={startJob}
            onRevise={(target) => setView({ screen: "new", preset: { command: "revise", target } })}
            onBuild={(target) => setView({ screen: "new", preset: { command: "build", target } })}
          />
        )}
      </main>
    </div>
  );
}
