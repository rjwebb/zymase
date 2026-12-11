import { useState } from "react";
import { archiveBundle } from "./api.mjs";
import { bundleTitle, rowSummary } from "./board.mjs";
import { routeHash } from "./route.mjs";
import { dateTime } from "./time.mjs";
import { SourceErrors, useSources } from "./Work.jsx";
import { archivedBundles, archiveTargetOf, bundles } from "./work.mjs";

/**
 * The Archived screen: every archived bundle (archivedBundles), newest
 * archived first, as a table with a row each: its title (a link to its view),
 * its number of parts, when it was archived and an Unarchive button. Unarchiving does not
 * ask first and does not reopen the bundle's issues on GitHub; the bundle
 * leaves the list and goes back to the board at the stage its parts give it.
 * It loads from the same sources as the Bundles board, again as jobs wait or
 * end and as the server's copy of GitHub changes.
 *
 * At `#/archived`, opened by the "Archived" link in the Bundles board's header,
 * beside "Merged" (the top bar has no Archived link, and its Bundles link is
 * active here). It lists a bundle whose PRs are all merged too. It has the
 * board's load errors and "Refresh from GitHub". The heading is "Archived"
 * with the count, under a "← Bundles" link, and the screen says once that
 * unarchiving does not reopen a bundle's issues. Columns: Bundle (its title,
 * linking to its view), Parts, Archived (`<date time>`, empty when not known)
 * and a last one with no header holding "Unarchive"; ties and bundles with no
 * archived time come in updated-time order. Unarchive sends POST
 * /api/bundles/archive (by ID, or by issue for an issue bundle with no ID);
 * while it runs that row's button is disabled, an error shows in the screen's
 * error note, and on success the screen reloads. There are no other actions.
 * With none it says "No archived bundles.", and while loading "Loading…".
 */
export function Archived({ jobsVersion }) {
  const { sources, error, setError, refresh } = useSources(jobsVersion);
  const [busy, setBusy] = useState(/** @type {string[]} */ ([]));
  const list = sources ? archivedBundles(bundles(sources)) : [];

  const unarchive = async (bundle) => {
    const target = archiveTargetOf(bundle);
    if (!target) return;
    setBusy((keys) => [...keys, bundle.key]);
    try {
      await archiveBundle(target, false);
      await refresh();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy((keys) => keys.filter((key) => key !== bundle.key));
    }
  };

  return (
    <section className="archived-screen">
      <p>
        <a className="small" href={routeHash({ screen: "bundles" })}>
          ← Bundles
        </a>
      </p>
      <div className="heading">
        <h2>
          Archived
          {sources && <span className="muted"> · {list.length}</span>}
        </h2>
        <button type="button" onClick={refresh}>
          Refresh from GitHub
        </button>
      </div>
      <p className="muted small">Unarchiving a bundle does not reopen its issues on GitHub.</p>
      <SourceErrors sources={sources} error={error} setError={setError} />
      {!sources && !error && <p className="muted">Loading…</p>}
      {sources && !list.length && <p className="muted">No archived bundles.</p>}
      {list.length > 0 && (
        <table className="list archived-table">
          <thead>
            <tr>
              <th>Bundle</th>
              <th>Parts</th>
              <th>Archived</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.map((bundle) => {
              const { parts } = rowSummary(bundle);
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
                  <td className="when">
                    {bundle.archived && dateTime(Date.parse(bundle.archived))}
                  </td>
                  <td>
                    {archiveTargetOf(bundle) && (
                      <button
                        type="button"
                        disabled={busy.includes(bundle.key)}
                        onClick={() => unarchive(bundle)}
                      >
                        Unarchive
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}
