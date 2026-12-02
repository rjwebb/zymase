import { useCallback, useEffect, useState } from "react";
import { api } from "./api.mjs";

/**
 * What revise names a draft file by: its first part's issue number (123.md, 123-2.md) or
 * key (some-idea.md, some-idea-2.md), since part 1 carries the session log.
 * @param {string} file
 * @param {number} [part]
 */
const reviseTarget = (file, part = 1) =>
  file.replace(part > 1 ? new RegExp(`(?:-${part})?\\.md$`) : /\.md$/, "");

/** The drafts in .factory/packets/, with an editor and the jobs that act on one. */
export function Packets({ onStart, onRevise }) {
  const [packets, setPackets] = useState([]);
  const [open, setOpen] = useState(null);
  const [text, setText] = useState("");
  const [saved, setSaved] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(() => {
    api("/api/packets")
      .then(setPackets)
      .catch((e) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  const edit = async (file) => {
    try {
      const draft = await api(`/api/packets/${encodeURIComponent(file)}`);
      setOpen(file);
      setText(draft.text);
      setSaved(draft.text);
      setError("");
    } catch (e) {
      setError(e.message);
    }
  };
  const save = async () => {
    try {
      await api(`/api/packets/${encodeURIComponent(open)}`, { method: "PUT", body: { text } });
      setSaved(text);
      load();
    } catch (e) {
      setError(e.message);
    }
  };
  const start = (spec) => onStart(spec).catch((e) => setError(e.message));
  const current = packets.find((p) => p.file === open);

  return (
    <section>
      <h2>Packets</h2>
      {error && <p className="error">{error}</p>}
      <table className="list">
        <thead>
          <tr>
            <th>file</th>
            <th>title</th>
            <th>issue</th>
            <th>part</th>
            <th>lint</th>
          </tr>
        </thead>
        <tbody>
          {packets.map((p) => (
            <tr key={p.file} className={p.file === open ? "active" : ""}>
              <td>
                <button type="button" className="link" onClick={() => edit(p.file)}>
                  {p.file}
                </button>
              </td>
              <td>{p.title}</td>
              <td>{p.issue ? `#${p.issue}` : "not posted"}</td>
              <td>{p.of > 1 ? `${p.part} of ${p.of}` : ""}</td>
              <td>
                {p.missing.length ? (
                  <span className="state ESCALATE" title={p.missing.join(", ")}>
                    ✗ {p.missing.length} empty
                  </span>
                ) : p.warnings.length ? (
                  <span title={p.warnings.join("\n")}>! {p.warnings.length}</span>
                ) : (
                  <span className="state PR_READY">✓</span>
                )}
              </td>
            </tr>
          ))}
          {!packets.length && (
            <tr>
              <td colSpan={5} className="muted">
                No drafts in .factory/packets/.
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {open && (
        <div className="editor">
          <h3>{open}</h3>
          {current?.warnings.map((w) => (
            <p key={w} className="muted">
              ! {w}
            </p>
          ))}
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={30} />
          <div className="buttons">
            <button type="button" className="primary" onClick={save} disabled={text === saved}>
              Save
            </button>
            <button
              type="button"
              onClick={() => start({ command: "check", target: current?.path ?? open })}
            >
              Check
            </button>
            <button type="button" onClick={() => onRevise(reviseTarget(open, current?.part))}>
              Revise…
            </button>
            <button
              type="button"
              onClick={() => start({ command: "post", target: current?.path ?? open })}
            >
              Post
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
