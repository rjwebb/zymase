import { bundleTitle, rowSummary } from "./board.mjs";
import { routeHash } from "./route.mjs";
import { dateTime } from "./time.mjs";
import { SourceErrors, useSources } from "./Work.jsx";
import { bundles, mergedBundles } from "./work.mjs";

/**
 * The Merged screen (`#/merged`, opened by the "Merged" link in the Bundles
 * board's header; the top bar has none): every bundle whose parts all have a
 * merged PR (mergedBundles; not a split with only some parts merged, nor an
 * archived bundle), newest first by updated time. Its heading is "Merged"
 * with the count, under "← Bundles". A table with a row each: Bundle (its
 * title, a link to its view), Parts, PRs (each part's PR as a `#n` link to
 * GitHub), Cost (the sum of its parts' latest runs' costs) and Updated (empty
 * when not known); "No merged bundles." with none, "Loading…" while loading.
 * It loads from the same sources as the Bundles board, again as jobs wait or
 * end and as the server's copy of GitHub changes, with the same load errors
 * (a gh failure to list the PRs shows, and the PRs it last listed are kept)
 * and "Refresh from GitHub".
 */
export function Merged({ jobsVersion }) {
  const { sources, error, setError, refresh } = useSources(jobsVersion);
  const list = sources ? mergedBundles(bundles(sources)) : [];

  return (
    <section className="merged-screen">
      <p>
        <a className="small" href={routeHash({ screen: "bundles" })}>
          ← Bundles
        </a>
      </p>
      <div className="heading">
        <h2>
          Merged
          {sources && <span className="muted"> · {list.length}</span>}
        </h2>
        <button type="button" onClick={refresh}>
          Refresh from GitHub
        </button>
      </div>
      <SourceErrors sources={sources} error={error} setError={setError} />
      {!sources && !error && <p className="muted">Loading…</p>}
      {sources && !list.length && <p className="muted">No merged bundles.</p>}
      {list.length > 0 && (
        <table className="list merged-table">
          <thead>
            <tr>
              <th>Bundle</th>
              <th>Parts</th>
              <th>PRs</th>
              <th className="cost">Cost</th>
              <th>Updated</th>
            </tr>
          </thead>
          <tbody>
            {list.map((bundle) => {
              const { parts, cost } = rowSummary(bundle);
              return (
                <tr key={bundle.key}>
                  <td>
                    <a
                      className="merged-title"
                      href={routeHash({ screen: "bundle", key: bundle.id ?? bundle.key })}
                    >
                      {bundleTitle(bundle)}
                    </a>
                  </td>
                  <td>{parts}</td>
                  <td>
                    <span className="merged-prs">
                      {bundle.parts.map(
                        (part) =>
                          part.pr && (
                            <a
                              key={part.pr.number}
                              href={part.pr.url}
                              target="_blank"
                              rel="noreferrer"
                            >
                              #{part.pr.number}
                            </a>
                          ),
                      )}
                    </span>
                  </td>
                  <td className="cost">${cost.toFixed(2)}</td>
                  <td className="when">{bundle.updated != null && dateTime(bundle.updated)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}
