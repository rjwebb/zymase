import { useCallback, useEffect, useState } from "react";
import { api, refreshGithub, watchGithub } from "./api.mjs";
import { reviseTarget } from "./targets.mjs";
import { listedItems, workItems } from "./work.mjs";

/** A draft's lint result as a mark: ✗ for empty sections, ! for warnings, else ✓. */
function Lint({ lint }) {
  if (!lint) return null;
  if (lint.missing.length)
    return (
      <span className="state ESCALATE" title={lint.missing.join(", ")}>
        ✗ {lint.missing.length} empty
      </span>
    );
  if (lint.warnings.length)
    return <span title={lint.warnings.join("\n")}>! {lint.warnings.length}</span>;
  return <span className="state PR_READY">✓</span>;
}

/** A part's issue, linked when its URL is known, or "not posted". */
function Issue({ part }) {
  if (!part.issue) return <span className="muted">not posted</span>;
  return part.issueUrl ? (
    <a href={part.issueUrl} target="_blank" rel="noreferrer">
      #{part.issue}
    </a>
  ) : (
    <span>#{part.issue}</span>
  );
}

/** A part's PR: #number linking to it, with its state as a badge. */
function PrCell({ pr }) {
  if (!pr) return null;
  return (
    <span className="pr">
      <a href={pr.url} target="_blank" rel="noreferrer">
        #{pr.number}
      </a>{" "}
      <span className={`badge pr-${pr.state}`}>{pr.state}</span>
    </span>
  );
}

/**
 * A part's latest run (state, reasons, cost) and its PR, or the search for
 * the run branch's PRs when no PR was found.
 */
function RunCell({ run, pr }) {
  if (!run) return pr ? <PrCell pr={pr} /> : null;
  return (
    <span className="run">
      <span className={`state ${run.state}`}>{run.state}</span>
      {run.reasons.length > 0 && <span className="muted"> {run.reasons.join("; ")}</span>}
      <span> ${Number(run.cost).toFixed(2)}</span>
      {pr ? (
        <>
          {" "}
          <PrCell pr={pr} />
        </>
      ) : (
        run.prs && (
          <>
            {" "}
            <a href={run.prs} target="_blank" rel="noreferrer">
              PR
            </a>
          </>
        )
      )}
    </span>
  );
}

/** An item's idea in one line: a local idea's first line, or its issue. */
function IdeaCell({ idea }) {
  if (!idea) return <span className="muted">no idea</span>;
  if (idea.kind === "local") return <span title={idea.path}>{idea.title}</span>;
  return (
    <span>
      {idea.url ? (
        <a href={idea.url} target="_blank" rel="noreferrer">
          #{idea.number}
        </a>
      ) : (
        `#${idea.number}`
      )}
      {idea.title ? ` ${idea.title}` : ""}
    </span>
  );
}

/** One part of an opened item: its editor (when it has a draft here) and its actions. */
function PartPanel({ part, item, start, onRevise, onBuild, onSaved, setError }) {
  const [text, setText] = useState(null);
  const [saved, setSaved] = useState(null);

  useEffect(() => {
    if (!part.file) return;
    api(`/api/packets/${encodeURIComponent(part.file)}`)
      .then((draft) => {
        setText(draft.text);
        setSaved(draft.text);
      })
      .catch((e) => setError(e.message));
  }, [part.file, setError]);

  const save = async () => {
    try {
      await api(`/api/packets/${encodeURIComponent(part.file)}`, { method: "PUT", body: { text } });
      setSaved(text);
      onSaved();
    } catch (e) {
      setError(e.message);
    }
  };
  const build = () =>
    part.run
      ? onBuild(String(part.issue))
      : start({ command: "build", target: String(part.issue) });
  const canBuild = (item.stage === "posted" || item.stage === "built") && part.issue;

  return (
    <div className="editor">
      <h4>
        {part.file ?? `#${part.issue ?? ""} (no draft here)`}
        {part.of > 1 ? ` · part ${part.part} of ${part.of}` : ""} · <Issue part={part} />{" "}
        <RunCell run={part.run} pr={part.pr} />
      </h4>
      {part.lint?.missing.length > 0 && (
        <p className="error">✗ empty: {part.lint.missing.join(", ")}</p>
      )}
      {part.lint?.warnings.map((w) => (
        <p key={w} className="muted">
          ! {w}
        </p>
      ))}
      {part.file && text !== null && (
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={20} />
      )}
      <div className="buttons">
        {part.file && (
          <>
            <button type="button" className="primary" onClick={save} disabled={text === saved}>
              Save
            </button>
            <button type="button" onClick={() => start({ command: "check", target: part.path })}>
              Check
            </button>
            <button type="button" onClick={() => onRevise(reviseTarget(part.file, part.part))}>
              Revise…
            </button>
            <button type="button" onClick={() => start({ command: "post", target: part.path })}>
              Post
            </button>
          </>
        )}
        {canBuild && (
          <button type="button" onClick={build}>
            {part.run ? "Build…" : "Build"}
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * The pieces of work: each idea (local, or an open GitHub issue) with its
 * draft's parts and each part's latest run, and the actions for its stage.
 */
export function Work({ initialKey, onStart, onRevise, onBuild }) {
  const [sources, setSources] = useState(null);
  const [open, setOpen] = useState(initialKey ?? null);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    // Without the PRs nothing is merged, so nothing is hidden and the rest still lists.
    const prs = api("/api/prs").catch((e) => ({
      prs: [],
      prsError: `could not list the GitHub pull requests: ${e.message}`,
    }));
    Promise.all([api("/api/ideas"), api("/api/packets"), api("/api/runs"), prs])
      .then(([ideas, packets, runs, prList]) =>
        setSources({ ideas, packets, runs, prs: prList.prs, prsError: prList.prsError }),
      )
      .catch((e) => setError(e.message));
  }, []);
  useEffect(load, [load]);
  // The issues and PRs come from the server's copy, which says when it changes; a reload
  // replaces only `sources`, so an open item and its editors keep their state.
  useEffect(() => watchGithub(load), [load]);
  const refresh = () =>
    refreshGithub()
      .then(load)
      .catch((e) => setError(e.message));

  const start = (spec) => onStart(spec).catch((e) => setError(e.message));
  const all = sources ? workItems(sources) : [];
  // An item whose PRs are all merged is left out of the list, but still opens by key.
  const items = listedItems(all);
  const current = all.find((i) => i.key === open);

  return (
    <section>
      <div className="heading">
        <h2>Work</h2>
        <button type="button" onClick={refresh}>
          Refresh from GitHub
        </button>
      </div>
      {error && <p className="error">{error}</p>}
      {sources?.ideas.issuesError && <p className="error">{sources.ideas.issuesError}</p>}
      {sources?.prsError && <p className="error">{sources.prsError}</p>}
      <table className="list work">
        <thead>
          <tr>
            <th>idea</th>
            <th>stage</th>
            <th>parts</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.key} className={item.key === open ? "active" : ""}>
              <td>
                <button type="button" className="link" onClick={() => setOpen(item.key)}>
                  {item.key}
                </button>
                <div>
                  <IdeaCell idea={item.idea} />
                </div>
              </td>
              <td>{item.stage}</td>
              <td>
                {item.parts.map((part) => (
                  <div key={part.file ?? part.run?.dir} className="part">
                    {part.file && <span title={part.path}>{part.title || part.file}</span>}{" "}
                    <Issue part={part} />
                    {part.of > 1 && <span className="muted"> {`${part.part} of ${part.of}`}</span>}{" "}
                    <Lint lint={part.lint} /> <RunCell run={part.run} pr={part.pr} />
                  </div>
                ))}
              </td>
            </tr>
          ))}
          {sources && !items.length && (
            <tr>
              <td colSpan={3} className="muted">
                No ideas, drafts or runs.
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {current && (
        <div className="work-item">
          <h3>{current.key}</h3>
          {current.idea?.kind === "local" && <pre className="prose">{current.idea.text}</pre>}
          {current.idea?.kind === "issue" && (
            <p>
              <IdeaCell idea={current.idea} />
            </p>
          )}
          {current.stage === "idea" && (
            <div className="buttons">
              <button
                type="button"
                className="primary"
                onClick={() =>
                  start({
                    command: "draft",
                    target:
                      current.idea?.kind === "local"
                        ? current.idea.path
                        : String(current.idea?.number),
                  })
                }
              >
                Draft
              </button>
            </div>
          )}
          {current.parts.map((part) => (
            <PartPanel
              key={part.file ?? part.run?.dir}
              part={part}
              item={current}
              start={start}
              onRevise={onRevise}
              onBuild={onBuild}
              onSaved={load}
              setError={setError}
            />
          ))}
        </div>
      )}
    </section>
  );
}
