import { useEffect, useState } from "react";
import { api } from "./api.mjs";
import { ErrorNote } from "./ErrorNote.jsx";
import { packetTargets } from "./targets.mjs";

/**
 * Each subcommand's arguments and options, as `zymase <subcommand> --help`
 * lists them. A field is [name, label, kind, default].
 */
const FORMS = {
  draft: {
    target: "issue number (123) or a description of a new issue",
    fields: [
      ["model", "model", "text", ""],
      ["budget", "budget (USD, per round)", "text", "2"],
      ["force", "overwrite an existing draft", "bool", false],
      ["ask", "ask the questions here", "bool", true],
    ],
  },
  revise: {
    target: "issue number or draft key",
    comment: true,
    fields: [
      ["model", "model", "text", ""],
      ["budget", "budget (USD, per round)", "text", "2"],
      ["ask", "ask the questions here", "bool", true],
    ],
  },
  check: { target: "issue number or draft file (.factory/packets/123.md)", fields: [] },
  post: {
    target: "draft file (.factory/packets/123.md)",
    fields: [["yes", "post every part of a split without asking", "bool", false]],
  },
  build: {
    target: "issue number",
    fields: [
      ["post", "post: push and open the draft PR, or comment on the issue", "bool", false],
      ["dryRun", "dry run: check the packet and print the prompt; run nothing", "bool", false],
      ["force", "force: remove the earlier run's worktree and branch first", "bool", false],
      ["model", "model", "text", ""],
      ["budget", "budget (USD, across the run)", "text", "5"],
      ["repairs", "repair rounds after failed checks", "text", "1"],
    ],
  },
};

const defaults = (command) =>
  Object.fromEntries(FORMS[command].fields.map(([name, , , value]) => [name, value]));

/** The new job form: a tab per subcommand. */
export function NewJob({ preset, onStart }) {
  const [command, setCommand] = useState(preset?.command ?? "draft");
  const [target, setTarget] = useState(preset?.target ?? "");
  const [comment, setComment] = useState("");
  const [opts, setOpts] = useState(() => defaults(preset?.command ?? "draft"));
  const [error, setError] = useState("");
  const [packets, setPackets] = useState([]);
  const [loadError, setLoadError] = useState("");
  const form = FORMS[command];
  const lists = command !== "draft";
  const targets = packetTargets(command, packets);

  useEffect(() => {
    api("/api/packets")
      .then(setPackets)
      .catch((e) => setLoadError(e.message));
  }, []);

  const pick = (next) => {
    setCommand(next);
    setOpts(defaults(next));
    setError("");
  };
  const submit = async (e) => {
    e.preventDefault();
    const sent = Object.fromEntries(
      Object.entries(opts).filter(([name, value]) => !(name === "model" && value === "")),
    );
    try {
      await onStart({ command, target, ...(form.comment ? { comment } : {}), opts: sent });
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <section>
      <h2>New job</h2>
      <div className="tabs">
        {Object.keys(FORMS).map((name) => (
          <button
            type="button"
            key={name}
            className={name === command ? "active" : ""}
            onClick={() => pick(name)}
          >
            {name}
          </button>
        ))}
      </div>
      <form className="new-job" onSubmit={submit}>
        <label>
          <span>{form.target}</span>
          <input value={target} onChange={(e) => setTarget(e.target.value)} required />
        </label>
        {lists &&
          (loadError ? (
            <ErrorNote message={loadError} />
          ) : targets.length ? (
            <ul className="targets">
              {targets.map((t) => (
                <li key={t.target}>
                  <button
                    type="button"
                    className={t.target === target ? "active" : ""}
                    onClick={() => setTarget(t.target)}
                  >
                    {t.label}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">
              {command === "build" ? "No posted drafts." : "No drafts in .factory/packets/."}
            </p>
          ))}
        {form.comment && (
          <label>
            <span>comment</span>
            <textarea
              rows={3}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              required
            />
          </label>
        )}
        {form.fields.map(([name, label, kind]) =>
          kind === "bool" ? (
            <label key={name} className="check">
              <input
                type="checkbox"
                checked={opts[name]}
                onChange={(e) => setOpts({ ...opts, [name]: e.target.checked })}
              />
              <span>{label}</span>
            </label>
          ) : (
            <label key={name}>
              <span>{label}</span>
              <input
                value={opts[name]}
                onChange={(e) => setOpts({ ...opts, [name]: e.target.value })}
              />
            </label>
          ),
        )}
        <div className="buttons">
          <button type="submit" className="primary">
            Start zymase {command}
          </button>
        </div>
        <ErrorNote message={error} onDismiss={() => setError("")} />
      </form>
    </section>
  );
}
