import { useCallback, useEffect, useRef, useState } from "react";
import { api, refreshGithub, watchGithub } from "./api.mjs";
import { setDirty } from "./dirty.mjs";
import { ErrorNote } from "./ErrorNote.jsx";
import { reviseTarget } from "./targets.mjs";
import { DEFAULT_STAGES, findItem, itemsAt, STAGES, stageCounts, workItems } from "./work.mjs";

/**
 * A draft's lint result: the empty sections by name, the warnings in a list
 * that opens, or ✓.
 */
function Lint({ lint }) {
  if (!lint) return null;
  const { missing, warnings } = lint;
  if (!missing.length && !warnings.length) return <span className="state PR_READY">✓</span>;
  return (
    <>
      {missing.length > 0 && <span className="state ESCALATE">✗ empty: {missing.join(", ")} </span>}
      {warnings.length > 0 && (
        <details className="warnings">
          <summary>
            ! {warnings.length} {warnings.length === 1 ? "warning" : "warnings"}
          </summary>
          <ul>
            {warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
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
  if (idea.kind === "local") return <span>{idea.title}</span>;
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

/** Revise's comment and its ask box, under the part it revises. */
function ReviseForm({ dirty, onStart, onCancel, onMore }) {
  const [comment, setComment] = useState("");
  const [ask, setAsk] = useState(true);
  const field = useRef(null);
  useEffect(() => field.current?.focus({ preventScroll: true }), []);
  return (
    <form
      className="inline-form"
      onSubmit={(e) => {
        e.preventDefault();
        onStart({ comment, opts: { ask } });
      }}
    >
      <label>
        <span>What should change in the draft?</span>
        <textarea
          rows={3}
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          required
          ref={field}
        />
      </label>
      <label className="check">
        <input type="checkbox" checked={ask} onChange={(e) => setAsk(e.target.checked)} />
        <span>ask the questions here</span>
      </label>
      <div className="buttons">
        <button type="submit" className="primary" disabled={!comment.trim()}>
          {dirty ? "Save and revise" : "Revise"}
        </button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="link" onClick={onMore}>
          More options…
        </button>
      </div>
    </form>
  );
}

/** Asks before posting: posting writes to GitHub, where others see it. */
function PostConfirm({ part, dirty, onPost, onCancel }) {
  return (
    <div className="inline-form confirm">
      <p>
        {part.issue
          ? `Write this draft to issue #${part.issue} on GitHub?`
          : "Open a new GitHub issue, labelled factory, from this draft?"}{" "}
        {part.of > 1 && "Post asks again before posting every part of the split. "}
        <span className="muted">Others with access to the repository will see it.</span>
      </p>
      <div className="buttons">
        <button type="button" className="primary" onClick={onPost}>
          {dirty ? "Save and post" : "Post"}
        </button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/** Build's options that matter from here: post, force (after an earlier run) and budget. */
function BuildForm({ part, dirty, onStart, onCancel, onMore }) {
  const [post, setPost] = useState(true);
  const [force, setForce] = useState(false);
  const [budget, setBudget] = useState("5");
  return (
    <form
      className="inline-form"
      onSubmit={(e) => {
        e.preventDefault();
        onStart({ post, force, budget });
      }}
    >
      {dirty && (
        <p className="error">
          A build works from issue #{part.issue} as posted, not from the unsaved edits here.
        </p>
      )}
      <label className="check">
        <input type="checkbox" checked={post} onChange={(e) => setPost(e.target.checked)} />
        <span>post: push and open the draft PR, or comment on the issue</span>
      </label>
      {part.run && (
        <label className="check">
          <input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} />
          <span>
            force: remove the earlier run's worktree and branch first
            {post ? ", and close its PR" : ""}
          </span>
        </label>
      )}
      <label className="short">
        <span>budget (USD, across the run)</span>
        <input value={budget} onChange={(e) => setBudget(e.target.value)} />
      </label>
      <div className="buttons">
        <button type="submit" className="primary">
          {post ? "Build and open a PR" : "Build locally"}
        </button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="link" onClick={onMore}>
          More options…
        </button>
      </div>
    </form>
  );
}

/**
 * One part of an opened item: its editor (when it has a draft here) and its
 * actions. Check, Revise and Post act on the file, so they save unsaved edits
 * first. After each job waits or ends (`version`) the draft is read again: an
 * unedited editor takes the new text, and an edited one says the file changed.
 */
function PartPanel({ part, item, start, onMoreOptions, onSaved, setError, version }) {
  const [text, setText] = useState(null);
  const [saved, setSaved] = useState(null);
  const [onDisk, setOnDisk] = useState(null);
  const [action, setAction] = useState(null);
  const dirty = text !== null && text !== saved;
  const id = part.file ?? "";
  const latest = useRef({ text, saved });
  latest.current = { text, saved };

  useEffect(() => setDirty(id, dirty), [id, dirty]);
  useEffect(() => () => setDirty(id, false), [id]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: version re-reads the draft
  useEffect(() => {
    if (!part.file) return;
    api(`/api/packets/${encodeURIComponent(part.file)}`)
      .then((draft) => {
        const { text: current, saved: last } = latest.current;
        if (current === null || current === last) {
          setText(draft.text);
          setSaved(draft.text);
          setOnDisk(null);
        } else if (draft.text !== last) setOnDisk(draft.text);
      })
      .catch((e) => {
        // A revise can merge a split and delete this part; the reloaded list drops it.
        if (e.message !== "no such draft") setError(e.message);
      });
  }, [part.file, version, setError]);

  /** Saves unsaved edits; resolves whether the file holds the editor's text. */
  const save = async () => {
    if (!dirty) return true;
    try {
      await api(`/api/packets/${encodeURIComponent(part.file)}`, { method: "PUT", body: { text } });
      setSaved(text);
      setOnDisk(null);
      onSaved();
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    }
  };
  const saveThenStart = async (spec) => {
    if (await save()) start(spec);
  };
  const loadDisk = () => {
    setText(onDisk);
    setSaved(onDisk);
    setOnDisk(null);
  };
  const target = part.file ? reviseTarget(part.file, part.part) : "";
  const canBuild = (item.stage === "posted" || item.stage === "built") && part.issue;
  const toggle = (name) => setAction(action === name ? null : name);

  return (
    <div className="editor">
      <h4>
        <span title={part.path ?? undefined}>
          {part.path ?? `#${part.issue ?? ""} (no draft here)`}
        </span>
        {part.of > 1 ? ` · part ${part.part} of ${part.of}` : ""} · <Issue part={part} />{" "}
        <RunCell run={part.run} pr={part.pr} />
      </h4>
      {part.lint && (part.lint.missing.length > 0 || part.lint.warnings.length > 0) && (
        <div className="lint">
          {part.lint.missing.length > 0 && (
            <p className="error">✗ empty: {part.lint.missing.join(", ")}</p>
          )}
          {part.lint.warnings.map((w) => (
            <p key={w} className="muted">
              ! {w}
            </p>
          ))}
        </div>
      )}
      {onDisk !== null && (
        <div className="error note">
          <span>The file changed on disk since you started editing (a job wrote it).</span>
          <button type="button" onClick={loadDisk}>
            Load it, dropping your edits
          </button>
        </div>
      )}
      {part.file && text !== null && (
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={20}
          aria-label={`${part.file} text`}
        />
      )}
      <div className="buttons">
        {part.file && (
          <>
            <button type="button" className="primary" onClick={save} disabled={!dirty}>
              {dirty ? "Save" : "Saved"}
            </button>
            <button
              type="button"
              onClick={() => saveThenStart({ command: "check", target: part.path })}
            >
              {dirty ? "Save and check" : "Check"}
            </button>
            <button
              type="button"
              className={action === "revise" ? "active" : ""}
              onClick={() => toggle("revise")}
            >
              Revise…
            </button>
            <button
              type="button"
              className={action === "post" ? "active" : ""}
              onClick={() => toggle("post")}
            >
              Post…
            </button>
          </>
        )}
        {canBuild && (
          <button
            type="button"
            className={action === "build" ? "active" : ""}
            onClick={() => toggle("build")}
          >
            Build…
          </button>
        )}
      </div>
      {action === "revise" && (
        <ReviseForm
          dirty={dirty}
          onStart={({ comment, opts }) =>
            saveThenStart({ command: "revise", target, comment, opts })
          }
          onCancel={() => setAction(null)}
          onMore={() => onMoreOptions("revise", target)}
        />
      )}
      {action === "post" && (
        <PostConfirm
          part={part}
          dirty={dirty}
          onPost={() => saveThenStart({ command: "post", target: part.path })}
          onCancel={() => setAction(null)}
        />
      )}
      {action === "build" && (
        <BuildForm
          part={part}
          dirty={dirty}
          onStart={(opts) => start({ command: "build", target: String(part.issue), opts })}
          onCancel={() => setAction(null)}
          onMore={() => onMoreOptions("build", String(part.issue))}
        />
      )}
    </div>
  );
}

/** A box to write a new idea into .factory/ideas/; the written idea opens. */
function NewIdea({ onAdded }) {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const add = async (event) => {
    event.preventDefault();
    try {
      const idea = await api("/api/ideas", { method: "POST", body: { text } });
      setText("");
      setError("");
      onAdded(idea.file.replace(/\.md$/, ""));
    } catch (e) {
      setError(e.message);
    }
  };
  return (
    <details className="new-idea">
      <summary>New idea</summary>
      <form className="new-job" onSubmit={add}>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={4}
          placeholder="What should change, and why"
          aria-label="New idea"
        />
        <div className="buttons">
          <button type="submit" className="primary" disabled={!text.trim()}>
            Add idea
          </button>
        </div>
        <ErrorNote message={error} onDismiss={() => setError("")} />
      </form>
    </details>
  );
}

const STAGES_KEY = "zymase-work-stages";

/** The stages the list showed last in this tab, or the default. */
function savedStages() {
  try {
    const stages = JSON.parse(window.sessionStorage.getItem(STAGES_KEY) ?? "null");
    if (Array.isArray(stages) && stages.every((s) => STAGES.includes(s))) return stages;
  } catch {
    // not JSON; the default
  }
  return DEFAULT_STAGES;
}

/**
 * The pieces of work: each idea (local, or an open GitHub issue) with its
 * draft's parts and each part's latest run, and the actions for its stage.
 * The open item is the route's (`openKey`, an item's key or a job's ref).
 */
export function Work({ openKey, onOpen, onClose, onStart, onMoreOptions, jobsVersion }) {
  const [sources, setSources] = useState(null);
  const [error, setError] = useState("");
  const [stages, setStages] = useState(savedStages);
  const detail = useRef(null);

  const load = useCallback(() => {
    // Without the PRs nothing is merged, so nothing is hidden and the rest still lists.
    const prs = api("/api/prs").catch((e) => ({
      prs: [],
      prsError: `could not list the GitHub pull requests: ${e.message}`,
    }));
    Promise.all([api("/api/ideas"), api("/api/packets"), api("/api/runs"), prs])
      .then(([ideas, packets, runs, prList]) => {
        setSources({ ideas, packets, runs, prs: prList.prs, prsError: prList.prsError });
        setError("");
      })
      .catch((e) => setError(e.message));
  }, []);
  // Loaded at the start and again each time a job starts waiting or ends, as jobs write
  // drafts and runs; a reload replaces only `sources`, so the editors keep their state.
  // biome-ignore lint/correctness/useExhaustiveDependencies: jobsVersion triggers the reload
  useEffect(load, [load, jobsVersion]);
  // The issues and PRs come from the server's copy, which says when it changes.
  useEffect(() => watchGithub(load), [load]);
  useEffect(() => {
    window.sessionStorage.setItem(STAGES_KEY, JSON.stringify(stages));
  }, [stages]);

  const refresh = () =>
    refreshGithub()
      .then(load)
      .catch((e) => setError(e.message));

  const start = (spec) => onStart(spec).catch((e) => setError(e.message));
  const all = sources ? workItems(sources) : [];
  const counts = stageCounts(all);
  const items = itemsAt(all, stages);
  // The open item, found by key, draft file or issue number; it opens whatever its stage.
  const current = findItem(all, openKey);

  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll only when another item opens
  useEffect(() => {
    if (current) detail.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [current?.key]);

  const toggleStage = (stage) =>
    setStages(
      stages.includes(stage)
        ? stages.filter((s) => s !== stage)
        : STAGES.filter((s) => s === stage || stages.includes(s)),
    );

  return (
    <section>
      <div className="heading">
        <h2>Work</h2>
        <button type="button" onClick={refresh}>
          Refresh from GitHub
        </button>
      </div>
      <ErrorNote message={error} onDismiss={() => setError("")} />
      <ErrorNote message={sources?.ideas.issuesError} />
      <ErrorNote message={sources?.prsError} />
      <NewIdea
        onAdded={(key) => {
          load();
          onOpen(key);
        }}
      />
      <fieldset className="chips">
        <legend>Stages shown</legend>
        {STAGES.map((stage) => (
          <button
            type="button"
            key={stage}
            aria-pressed={stages.includes(stage)}
            className={`chip ${stages.includes(stage) ? "on" : ""}`}
            onClick={() => toggleStage(stage)}
          >
            {stage} <span className="count">{counts[stage]}</span>
          </button>
        ))}
      </fieldset>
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
            <tr key={item.key} className={item.key === current?.key ? "active" : ""}>
              <td>
                <button type="button" className="link" onClick={() => onOpen(item.key)}>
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
                    {part.file && <span>{part.title || part.file}</span>} <Issue part={part} />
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
                {all.length ? "Nothing at the stages shown." : "No ideas, drafts or runs."}
              </td>
            </tr>
          )}
          {!sources && !error && (
            <tr>
              <td colSpan={3} className="muted">
                Loading…
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {sources && openKey && !current && (
        <p className="muted">
          No piece of work is named {openKey}.{" "}
          <button type="button" className="link" onClick={onClose}>
            Close
          </button>
        </p>
      )}
      {current && (
        <div className="work-item" ref={detail}>
          <div className="heading">
            <h3>
              {current.key} <span className="muted">· {current.stage}</span>
            </h3>
            <button type="button" onClick={onClose}>
              Close
            </button>
          </div>
          {current.idea?.kind === "local" && (
            <>
              <p className="muted">{current.idea.path}</p>
              <pre className="prose">{current.idea.text}</pre>
            </>
          )}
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
              onMoreOptions={onMoreOptions}
              onSaved={load}
              setError={setError}
              version={jobsVersion}
            />
          ))}
        </div>
      )}
    </section>
  );
}
