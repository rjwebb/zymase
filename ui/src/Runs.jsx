import { useEffect, useState } from "react";
import { api } from "./api.mjs";

/** The pull requests from a run's branch, on GitHub. */
const prsUrl = (run) =>
  run.issue?.url && run.branch
    ? `${run.issue.url.replace(/\/issues\/\d+$/, "/pulls")}?q=${encodeURIComponent(`is:pr head:${run.branch}`)}`
    : null;

/** The runs recorded in .factory/runs/, newest first. */
export function Runs() {
  const [runs, setRuns] = useState([]);
  const [error, setError] = useState("");
  useEffect(() => {
    api("/api/runs")
      .then(setRuns)
      .catch((e) => setError(e.message));
  }, []);
  return (
    <section>
      <h2>Runs</h2>
      {error && <p className="error">{error}</p>}
      <table className="list">
        <thead>
          <tr>
            <th>issue</th>
            <th>state</th>
            <th>why</th>
            <th>cost</th>
            <th>links</th>
          </tr>
        </thead>
        <tbody>
          {runs.map((run) => (
            <tr key={run.dir}>
              <td>
                {run.issue ? `#${run.issue.number} ${run.issue.title}` : run.dir}
                <div className="muted">{new Date(run.finishedAt).toLocaleString()}</div>
              </td>
              <td>
                <span className={`state ${run.state}`}>{run.state}</span>
              </td>
              <td>{run.reasons.join("; ")}</td>
              <td>${Number(run.cost).toFixed(2)}</td>
              <td>
                {run.issue?.url && (
                  <a href={run.issue.url} target="_blank" rel="noreferrer">
                    issue
                  </a>
                )}{" "}
                {prsUrl(run) && (
                  <a href={prsUrl(run)} target="_blank" rel="noreferrer">
                    PR
                  </a>
                )}
              </td>
            </tr>
          ))}
          {!runs.length && (
            <tr>
              <td colSpan={5} className="muted">
                No runs in .factory/runs/.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </section>
  );
}
