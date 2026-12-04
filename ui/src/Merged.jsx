import { bundleTitle, rowSummary } from "./board.mjs";
import { routeHash } from "./route.mjs";
import { dateTime } from "./time.mjs";
import { SourceErrors, useSources } from "./Work.jsx";
import { bundles, mergedBundles } from "./work.mjs";

/**
 * The Merged screen: every bundle whose parts all have a merged PR
 * (mergedBundles), newest first, as a table with a row each: its title (a
 * link to its view), its number of parts, each part's PR, its cost and when
 * it was last updated.
 * It loads from the same sources as the Bundles board, again as jobs wait or
 * end and as the server's copy of GitHub changes.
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
