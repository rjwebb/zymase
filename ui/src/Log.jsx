import { useEffect, useMemo, useState } from "react";
import { api } from "./api.mjs";
import { ErrorNote } from "./ErrorNote.jsx";
import { detailText, logUrl, timeLabel } from "./log.mjs";
import { routeHash } from "./route.mjs";

/**
 * The Log screen (`#/log`, opened by the "Log" link in the Bundles board's
 * header, beside "Merged" and "Archived"; the top bar has none): the actions
 * recorded in the checkout's action log (GET /api/log, .factory/log/
 * actions.db), newest first, at most the 500 newest the route gives with no
 * `limit`. Its heading is "Log" with the count shown, under "← Bundles".
 *
 * Two filters, Action (an action name, such as `post`) and Bundle (a bundle
 * ID), set the `action` and `bundle` query of GET /api/log (logUrl()); a blank
 * one is left out. A table with a row each:
 * - When: the local date and time; an approximate one (an entry imported and
 *   dated from a file's times, `approximate: true` in its details) has a
 *   leading `~` and a tooltip saying so, any other the exact ISO time as its
 *   tooltip (timeLabel());
 * - Action;
 * - Bundle: its ID, a link to the bundle's view, when there is one;
 * - Issue: its number, when there is one;
 * - Via: `cli`, `ui` or `import`;
 * - Details: the entry's other details, compactly (detailText()).
 * Entries are not linked to jobs: a job ID is per server and in memory. There
 * is nothing to edit, delete or export. "No entries." with none (or none
 * matching the filters), "Loading…" while loading, and a failed load in the
 * error note. It loads again as the filters change and as jobs wait or end
 * (`jobsVersion`), as Archived does.
 */
export function Log({ jobsVersion }) {
  const [action, setAction] = useState("");
  const [bundle, setBundle] = useState("");
  const [entries, setEntries] = useState(
    /** @type {import("./log.mjs").LogEntry[] | null} */ (null),
  );
  const [error, setError] = useState("");
  const url = logUrl({ action, bundle });
  // The load to make: the filters' URL as of the jobs' version, so a change in either loads again.
  const request = useMemo(() => ({ url, jobsVersion }), [url, jobsVersion]);

  useEffect(() => {
    let current = true;
    api(request.url).then(
      (data) => {
        if (!current) return;
        setEntries(data.entries ?? []);
        setError("");
      },
      (e) => current && setError(e.message),
    );
    return () => {
      current = false;
    };
  }, [request]);

  return (
    <section className="log-screen">
      <p>
        <a className="small" href={routeHash({ screen: "bundles" })}>
          ← Bundles
        </a>
      </p>
      <div className="heading">
        <h2>
          Log
          {entries && <span className="muted"> · {entries.length}</span>}
        </h2>
      </div>
      <div className="log-filters">
        <label>
          Action{" "}
          <input
            type="search"
            value={action}
            placeholder="e.g. post"
            onChange={(e) => setAction(e.target.value)}
          />
        </label>
        <label>
          Bundle{" "}
          <input
            type="search"
            value={bundle}
            placeholder="bundle ID"
            onChange={(e) => setBundle(e.target.value)}
          />
        </label>
      </div>
      <ErrorNote message={error} onDismiss={() => setError("")} />
      {!entries && !error && <p className="muted">Loading…</p>}
      {entries && !entries.length && <p className="muted">No entries.</p>}
      {entries && entries.length > 0 && (
        <table className="list log-table">
          <thead>
            <tr>
              <th>When</th>
              <th>Action</th>
              <th>Bundle</th>
              <th>Issue</th>
              <th>Via</th>
              <th>Details</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((entry) => {
              const time = timeLabel(entry);
              return (
                <tr key={entry.id}>
                  <td className="when" title={time.title}>
                    {time.label}
                  </td>
                  <td>{entry.action}</td>
                  <td className="log-bundle">
                    {entry.bundle && (
                      <a href={routeHash({ screen: "bundle", key: entry.bundle })}>
                        {entry.bundle}
                      </a>
                    )}
                  </td>
                  <td>{entry.issue ?? ""}</td>
                  <td>{entry.via ?? ""}</td>
                  <td className="log-details small">{detailText(entry)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}
