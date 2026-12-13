import { useCallback, useEffect, useState } from "react";
import { api } from "./api.mjs";
import { ErrorNote } from "./ErrorNote.jsx";
import { detailText, logUrl, timeLabel } from "./log.mjs";
import { routeHash } from "./route.mjs";

/**
 * The Log screen (`#/log`, opened by the "Log" link in the Bundles board's
 * header, beside "Merged" and "Archived"; the top bar has none): every action
 * recorded in the action log (`.factory/log/actions.db`, lib/log.mjs), newest
 * first, from GET /api/log (at most its default 500). Its heading is "Log"
 * with the count, under "← Bundles". A form with Action and Bundle (a bundle
 * ID) fields and "Filter" sets GET /api/log's `action` and `bundle` filters
 * (logUrl()); "Clear" empties both. A table with a row each: When (the local
 * date and time, with a leading `~` and a tooltip when the entry is an
 * import dated from a file's times; timeLabel()), Action, Bundle (a link to
 * the bundle's view when there is one), Issue, Via (cli, ui or import) and
 * Details (the entry's other details, compactly; detailText()). Entries do
 * not link to jobs: a job's ID is the server's, and an old entry's job may be
 * gone. Nothing here edits the log. "No entries." with none, "Loading…"
 * while loading; a load error shows in the screen's error note. It loads
 * again as jobs wait or end (`jobsVersion`).
 */
export function Log({ jobsVersion }) {
  const [entries, setEntries] = useState(
    /** @type {import("./log.mjs").LogEntry[] | null} */ (null),
  );
  const [error, setError] = useState("");
  const [action, setAction] = useState("");
  const [bundle, setBundle] = useState("");
  const [filters, setFilters] = useState({ action: "", bundle: "" });

  const load = useCallback(async () => {
    try {
      const data = await api(logUrl(filters));
      setEntries(data.entries ?? []);
      setError("");
    } catch (e) {
      setError(e.message);
    }
  }, [filters]);

  // Loads again whenever jobsVersion moves on (a job waited or ended), as Archived does.
  useEffect(() => {
    if (jobsVersion === undefined) return;
    load();
  }, [load, jobsVersion]);

  const filtered = filters.action || filters.bundle;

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
      <form
        className="log-filters"
        onSubmit={(e) => {
          e.preventDefault();
          setFilters({ action, bundle });
        }}
      >
        <label>
          Action <input value={action} onChange={(e) => setAction(e.target.value)} />
        </label>
        <label>
          Bundle <input value={bundle} onChange={(e) => setBundle(e.target.value)} />
        </label>
        <button type="submit">Filter</button>
        <button
          type="button"
          disabled={!filtered && !action && !bundle}
          onClick={() => {
            setAction("");
            setBundle("");
            setFilters({ action: "", bundle: "" });
          }}
        >
          Clear
        </button>
      </form>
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
              const when = timeLabel(entry);
              return (
                <tr key={entry.id}>
                  <td className="when" title={when.title}>
                    {when.text}
                  </td>
                  <td>{entry.action}</td>
                  <td>
                    {entry.bundle && (
                      <a href={routeHash({ screen: "bundle", key: entry.bundle })}>
                        {entry.bundle}
                      </a>
                    )}
                  </td>
                  <td>{entry.issue ?? ""}</td>
                  <td>{entry.via ?? ""}</td>
                  <td className="details">{detailText(entry)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}
