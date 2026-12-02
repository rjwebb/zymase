import { useCallback, useEffect, useState } from "react";
import { api, refreshGithub, watchGithub } from "./api.mjs";

/** An idea's stage as `zymase idea` prints it, the posted issue linked when its URL is known. */
function Stage({ idea, issueUrl }) {
  if (idea.stage !== "posted") return <span>{idea.stage}</span>;
  return issueUrl ? (
    <a href={issueUrl} target="_blank" rel="noreferrer">
      posted #{idea.issue}
    </a>
  ) : (
    <span>posted #{idea.issue}</span>
  );
}

/**
 * The ideas: the local ones in .factory/ideas/ with their stage, and the open
 * GitHub issues with no draft, each a Draft away; and a box to add one.
 */
export function Ideas({ onStart, onOpenWork }) {
  const [ideas, setIdeas] = useState({ local: [], issues: [] });
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [repoUrl, setRepoUrl] = useState("");

  const load = useCallback(() => {
    api("/api/ideas")
      .then((listed) => {
        setIdeas(listed);
        // The repository's issue URL prefix, from any listed issue, to link a posted idea.
        const url = listed.issues[0]?.url;
        if (url) setRepoUrl(url.replace(/\/\d+$/, ""));
      })
      .catch((e) => setError(e.message));
  }, []);
  useEffect(load, [load]);
  // The open issues come from the server's copy, which says when it changes.
  useEffect(() => watchGithub(load), [load]);
  const refresh = () =>
    refreshGithub()
      .then(load)
      .catch((e) => setError(e.message));

  const add = async (event) => {
    event.preventDefault();
    try {
      await api("/api/ideas", { method: "POST", body: { text } });
      setText("");
      setError("");
      load();
    } catch (e) {
      setError(e.message);
    }
  };
  const draft = (target) => onStart({ command: "draft", target }).catch((e) => setError(e.message));

  return (
    <section>
      <div className="heading">
        <h2>Ideas</h2>
        <button type="button" onClick={refresh}>
          Refresh from GitHub
        </button>
      </div>
      {error && <p className="error">{error}</p>}
      <form className="new-job" onSubmit={add}>
        <label>
          <span>New idea</span>
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={4}
            placeholder="What should change, and why"
          />
        </label>
        <div className="buttons">
          <button type="submit" className="primary" disabled={!text.trim()}>
            Add idea
          </button>
        </div>
      </form>

      <h3>Local ideas</h3>
      <table className="list">
        <thead>
          <tr>
            <th>idea</th>
            <th>stage</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {ideas.local.map((idea) => (
            <tr key={idea.file}>
              <td title={idea.path}>{idea.title}</td>
              <td>
                <Stage
                  idea={idea}
                  issueUrl={repoUrl && idea.issue ? `${repoUrl}/${idea.issue}` : ""}
                />
              </td>
              <td>
                {idea.stage === "idea" ? (
                  <button type="button" onClick={() => draft(idea.path)}>
                    Draft
                  </button>
                ) : (
                  <button type="button" onClick={() => onOpenWork(idea.file.replace(/\.md$/, ""))}>
                    Work
                  </button>
                )}
              </td>
            </tr>
          ))}
          {!ideas.local.length && (
            <tr>
              <td colSpan={3} className="muted">
                No ideas in .factory/ideas/.
              </td>
            </tr>
          )}
        </tbody>
      </table>

      <h3>GitHub issues with no draft</h3>
      {ideas.issuesError && <p className="error">{ideas.issuesError}</p>}
      <table className="list">
        <thead>
          <tr>
            <th>issue</th>
            <th>title</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {ideas.issues.map((issue) => (
            <tr key={issue.number}>
              <td>
                <a href={issue.url} target="_blank" rel="noreferrer">
                  #{issue.number}
                </a>
              </td>
              <td>{issue.title}</td>
              <td>
                <button type="button" onClick={() => draft(String(issue.number))}>
                  Draft
                </button>
              </td>
            </tr>
          ))}
          {!ideas.issues.length && !ideas.issuesError && (
            <tr>
              <td colSpan={3} className="muted">
                No open issues without a draft.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </section>
  );
}
