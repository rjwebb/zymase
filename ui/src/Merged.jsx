import { bundleTitle, rowSummary } from "./board.mjs";
import { routeHash } from "./route.mjs";
import { dateTime } from "./time.mjs";
import { SourceErrors, useSources } from "./Work.jsx";
import { bundles, mergedBundles } from "./work.mjs";

/**
 * The Merged screen: every bundle whose parts all have a merged PR
 * (mergedBundles), newest first, one line each with its title (a link to its
 * view), its parts, each part's PR, its cost and when it was last updated.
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
        <ul className="merged-list">
          {list.map((bundle) => {
            const { parts, cost } = rowSummary(bundle);
            return (
              <li key={bundle.key} className="merged-row">
                <a
                  className="merged-title"
                  href={routeHash({ screen: "bundle", key: bundle.id ?? bundle.key })}
                >
                  {bundleTitle(bundle)}
                </a>
                <span className="muted">
                  {parts} {parts === 1 ? "part" : "parts"}
                </span>
                <span className="merged-prs">
                  {bundle.parts.map(
                    (part) =>
                      part.pr && (
                        <a key={part.pr.number} href={part.pr.url} target="_blank" rel="noreferrer">
                          #{part.pr.number}
                        </a>
                      ),
                  )}
                </span>
                <span className="muted">${cost.toFixed(2)}</span>
                {bundle.updated != null && (
                  <span className="muted small">updated {dateTime(bundle.updated)}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
