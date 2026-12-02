import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, eventsUrl } from "./api.mjs";
import { displayItems, isAtBottom, jumpLabel } from "./events.mjs";

/**
 * One job: its events, followed until it exits, and its questions when it waits.
 * The log scrolls under the header like a terminal: while it is at the bottom
 * it follows new output; scrolled up, it holds still and a button counts the
 * items since then and jumps back.
 */
export function JobView({ id, job, onAnswered }) {
  const [events, setEvents] = useState([]);
  const paneRef = useRef(null);
  const [atBottom, setAtBottom] = useState(true);
  // How many items there were when the reader was last at the bottom.
  const [seen, setSeen] = useState(0);

  useEffect(() => {
    const source = new EventSource(eventsUrl(id));
    source.onmessage = (message) => {
      const event = JSON.parse(message.data);
      const index = Number(message.lastEventId);
      // A reconnect replays from the start; each event is kept at its index once.
      setEvents((prev) => {
        if (index < prev.length) return prev;
        const nextEvents = [...prev];
        nextEvents[index] = event;
        return nextEvents;
      });
      if (event.type === "exit") source.close();
    };
    return () => source.close();
  }, [id]);

  const items = useMemo(() => displayItems(events.filter(Boolean)), [events]);
  // Items only ever append, apart from the pending question at the end (keyed
  // "pending"), so an item's place among the others of its kind keys it.
  const counts = {};
  const keyed = items.map((item) => {
    counts[item.kind] = (counts[item.kind] ?? 0) + 1;
    return { item, key: item.pending ? "pending" : `${item.kind}-${counts[item.kind]}` };
  });
  const last = items.at(-1);
  const waiting = Boolean(last?.pending);

  // When the items change and the reader is at the bottom, stay there. Opening
  // a <details> changes height, not items, so it does not move the view.
  useLayoutEffect(() => {
    const pane = paneRef.current;
    if (!pane || !atBottom) return;
    pane.scrollTop = pane.scrollHeight;
    setSeen(items.length);
  }, [items, atBottom]);

  const onScroll = () => {
    const pane = paneRef.current;
    if (!pane) return;
    const bottom = isAtBottom(pane);
    setAtBottom(bottom);
    if (bottom) setSeen(items.length);
  };
  const jump = () => {
    const pane = paneRef.current;
    if (pane) pane.scrollTop = pane.scrollHeight;
  };
  return (
    <section className="job-view">
      <header>
        <h2>
          {job ? `zymase ${job.command} ${job.target}` : `job ${id}`}
          {job?.comment ? ` "${job.comment}"` : ""}
        </h2>
        {job && (
          <p className="muted">
            {job.state}
            {job.terminal ? ` · ${job.terminal}` : ""}
            {job.cost ? ` · $${job.cost.toFixed(2)}` : ""}
            {` · started ${new Date(job.startedAt).toLocaleTimeString()}`}
          </p>
        )}
      </header>
      <div className="log">
        <div className="items" ref={paneRef} onScroll={onScroll}>
          {keyed.map(({ item, key }) => (
            <Item key={key} item={item} id={id} onAnswered={onAnswered} />
          ))}
          {!items.length && <p className="muted">Starting…</p>}
        </div>
        {!atBottom && (
          <button type="button" className={`jump ${waiting ? "waiting" : ""}`} onClick={jump}>
            {jumpLabel(items.length - seen, waiting)}
          </button>
        )}
      </div>
    </section>
  );
}

function Item({ item, id, onAnswered }) {
  switch (item.kind) {
    case "text":
      return <p className="prose">{item.text}</p>;
    case "tool":
      return (
        <details className={`tool ${item.isError ? "failed" : ""}`}>
          <summary>
            {item.line}
            {item.result === null ? " …" : ""}
          </summary>
          <pre>{JSON.stringify(item.input, null, 2)}</pre>
          {item.result !== null && <pre className="result">{item.result}</pre>}
        </details>
      );
    case "out":
      return <pre className="line out">{item.text}</pre>;
    case "err":
      return <pre className="line err">{item.text}</pre>;
    case "result":
      return (
        <p className="muted">
          session turn ended{item.subtype ? ` (${item.subtype})` : ""}: ${item.cost.toFixed(2)}
        </p>
      );
    case "exit":
      return <p className={`exit ${item.code === 0 ? "ok" : "failed"}`}>exited with {item.code}</p>;
    case "questions":
      return item.pending ? (
        <Questions questions={item.questions} id={id} onAnswered={onAnswered} />
      ) : (
        <div className="answered">
          {(item.answers ?? []).map(({ q, a }) => (
            <p key={q}>
              <strong>{q}</strong> {a || <em>(kept the draft's guess)</em>}
            </p>
          ))}
        </div>
      );
    case "confirm":
      return item.pending ? (
        <Confirm item={item} id={id} onAnswered={onAnswered} />
      ) : (
        <p className="answered">
          <strong>{item.question}</strong> {item.answer ? "yes" : "no"}
        </p>
      );
    default:
      return null;
  }
}

/** Draft's or revise's questions: one field each; an empty one keeps the draft's guess. */
function Questions({ questions, id, onAnswered }) {
  const [answers, setAnswers] = useState(() => questions.map(() => ""));
  const [error, setError] = useState("");
  const send = async (given) => {
    try {
      await api(`/api/jobs/${id}/answers`, { method: "POST", body: { answers: given } });
      onAnswered();
    } catch (e) {
      setError(e.message);
    }
  };
  // Like Ctrl-D at the terminal: the answers up to the first empty field, and guesses after it.
  const keepRest = () => {
    const first = answers.findIndex((a) => !a.trim());
    send(first < 0 ? answers : answers.map((a, i) => (i < first ? a : "")));
  };
  return (
    <form
      className="questions"
      onSubmit={(e) => {
        e.preventDefault();
        send(answers);
      }}
    >
      <h3>Questions for you</h3>
      <p className="muted">An empty answer keeps the draft's guess.</p>
      {questions.map((q, i) => (
        <label key={q}>
          <span>
            {i + 1}/{questions.length} {q}
          </span>
          <textarea
            rows={2}
            value={answers[i]}
            onChange={(e) => setAnswers(answers.map((a, j) => (j === i ? e.target.value : a)))}
          />
        </label>
      ))}
      <div className="buttons">
        <button type="submit" className="primary">
          Submit
        </button>
        <button type="button" onClick={keepRest}>
          Keep the rest
        </button>
      </div>
      {error && <p className="error">{error}</p>}
    </form>
  );
}

/** A yes-or-no question, with its default picked out. */
function Confirm({ item, id, onAnswered }) {
  const [error, setError] = useState("");
  const send = async (yes) => {
    try {
      await api(`/api/jobs/${id}/answers`, { method: "POST", body: { confirm: yes } });
      onAnswered();
    } catch (e) {
      setError(e.message);
    }
  };
  return (
    <div className="questions">
      <h3>{item.question}</h3>
      <div className="buttons">
        <button type="button" className={item.fallback ? "primary" : ""} onClick={() => send(true)}>
          Yes{item.fallback ? " (default)" : ""}
        </button>
        <button
          type="button"
          className={item.fallback ? "" : "primary"}
          onClick={() => send(false)}
        >
          No{item.fallback ? "" : " (default)"}
        </button>
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}
