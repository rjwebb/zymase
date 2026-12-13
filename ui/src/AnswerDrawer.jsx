import { useEffect, useMemo, useRef, useState } from "react";
import {
  postAnswers,
  questionOptions,
  questionsWording,
  recentSteps,
  splitReason,
  stopJob,
  withOption,
} from "./answer.mjs";
import { api, eventsUrl } from "./api.mjs";
import { bundleTitle } from "./board.mjs";
import { ErrorNote } from "./ErrorNote.jsx";
import { displayItems } from "./events.mjs";
import { Confirm } from "./JobView.jsx";
import { duration } from "./jobs.mjs";
import { Markdown } from "./Markdown.jsx";

/** How many of the job's prose and tool items "What Claude has done so far" shows. */
const RECENT = 10;

/**
 * The job's display items (events.mjs), read from its event stream while the
 * drawer is open, as the job view reads them; the stream closes with the drawer.
 */
function useItems(id) {
  const [events, setEvents] = useState([]);
  useEffect(() => {
    const source = new EventSource(eventsUrl(id));
    source.onmessage = (message) => {
      const event = JSON.parse(message.data);
      const index = Number(message.lastEventId);
      setEvents((prev) => {
        if (index < prev.length) return prev;
        const next = [...prev];
        next[index] = event;
        return next;
      });
      if (event.type === "exit") source.close();
    };
    source.onerror = () => {
      if (source.readyState === EventSource.CLOSED) source.close();
    };
    return () => source.close();
  }, [id]);
  return useMemo(() => displayItems(events.filter(Boolean)), [events]);
}

/**
 * A waiting job's questions: a text box each. For draft and revise, a button
 * per choice the question offers (questionOptions) puts its label at the
 * start of the box and keeps any comment after it, so the box stays free
 * text, and an empty box keeps the draft's guess. For brainstorm
 * (questionsWording), the questions are open, an empty box skips one, and
 * "End and write the idea" sends the answers typed so far with `end: true`,
 * which is how a brainstorm is finished. Cmd-Enter or Ctrl-Enter sends.
 */
function DrawerQuestions({ id, command, questions, onAnswered, setError }) {
  const [answers, setAnswers] = useState(() => questions.map(() => ""));
  const [busy, setBusy] = useState(false);
  const first = useRef(null);
  const wording = questionsWording(command);
  useEffect(() => first.current?.focus({ preventScroll: true }), []);
  const set = (i, value) => setAnswers(answers.map((a, j) => (j === i ? value : a)));
  const send = async (end) => {
    setBusy(true);
    setError("");
    try {
      await postAnswers(id, end ? { answers, end: true } : { answers });
      onAnswered();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  const submit = (e) => {
    e.preventDefault();
    send(false);
  };
  // Cmd-Enter or Ctrl-Enter sends the answers from any field, as on the job screen.
  const onKeyDown = (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      e.currentTarget.form?.requestSubmit();
    }
  };
  return (
    <form className="drawer-questions" onSubmit={submit}>
      <p className="muted small drawer-note">{wording.note}</p>
      {questions.map((q, i) => {
        const options = wording.options ? questionOptions(q) : [];
        return (
          <div key={q} className="drawer-question">
            <label htmlFor={`answer-${i}`}>
              {i + 1}/{questions.length} {q}
            </label>
            {options.length > 0 && (
              <div className="answer-options">
                {options.map((o) => (
                  <button
                    key={o.label}
                    type="button"
                    className="answer-option"
                    title={o.text}
                    onClick={() => set(i, withOption(answers[i], o.label))}
                  >
                    {o.text === o.label ? o.label : `(${o.label}) ${o.text}`}
                  </button>
                ))}
              </div>
            )}
            <textarea
              id={`answer-${i}`}
              className="drawer-answer"
              rows={2}
              ref={i === 0 ? first : undefined}
              value={answers[i]}
              onKeyDown={onKeyDown}
              onChange={(e) => set(i, e.target.value)}
            />
          </div>
        );
      })}
      <button type="submit" className="primary drawer-send" disabled={busy}>
        Send answers and continue
      </button>
      {wording.end && (
        <button type="button" className="drawer-end" disabled={busy} onClick={() => send(true)}>
          {wording.end}
        </button>
      )}
    </form>
  );
}

/**
 * One part of a split being asked about: "Part n of m: <title>", which opens
 * to its draft rendered as Markdown, read from its file when first opened.
 */
function SplitPart({ part }) {
  const [text, setText] = useState(null);
  const [error, setError] = useState("");
  const load = (e) => {
    if (!e.currentTarget.open || text !== null) return;
    api(`/api/packets/${encodeURIComponent(part.file)}`)
      .then((draft) => setText(draft.text))
      .catch((err) => setError(err.message));
  };
  return (
    <details className="split-part" onToggle={load}>
      <summary className="split-part-title">
        Part {part.part} of {part.of}: {part.title || part.file}
      </summary>
      {error ? (
        <p className="muted small">{error}</p>
      ) : text === null ? (
        <p className="muted small">Loading…</p>
      ) : (
        <Markdown text={text} className="draft" />
      )}
    </details>
  );
}

/**
 * The split a draft or revise asks to keep ("keep the n packets?"): the
 * session's reason for it (splitReason) and each part (SplitPart), so the
 * answer can be given without leaving the board. The parts are the bundle's
 * drafts, written before the question is asked.
 */
function SplitSummary({ parts, reason }) {
  return (
    <section className="split-summary">
      {reason && <p className="split-reason">{reason}</p>}
      {parts.map((part) => (
        <SplitPart key={part.file} part={part} />
      ))}
    </section>
  );
}

/** One of the job's recent steps: its prose, or a tool call's line. */
function Step({ item }) {
  if (item.kind === "text") return <p className="prose step-prose">{item.text}</p>;
  return (
    <p className={`step-tool ${item.isError ? "failed" : ""}`}>
      {item.line}
      {item.result === null ? " …" : ""}
    </p>
  );
}

/**
 * A waiting job's questions in a drawer fixed to the right, over the Bundles
 * board, which stays where it was underneath; the address does not change.
 * `title` and `card` say which job it is (answer.mjs's drawerTitle; `card` is
 * its card, or a stand-in with its bundle and no part, or null), and `place`
 * is the card's cardPlace() (part and issue); the header also has the bundle,
 * how long it has waited (`waitingSince`) and its cost so far. A draft's or
 * revise's "keep the n packets?" shows the split above its Yes and No
 * (SplitSummary): the reason and each part, opening to its draft. "What Claude
 * has done so far", collapsed at first, lists the job's last RECENT prose and
 * tool steps. Send answers and continue, a brainstorm's End and write the
 * idea (DrawerQuestions), a confirm's Yes or No, and Stop job
 * (after a second click: "Stop it", or "Stop it (the worktree stays)" for a
 * build, / "Keep it running") post, then call `onChanged` (refreshing the job
 * list, so the card's amber border goes at once) and close; Later and Escape
 * close and post nothing, and the job keeps waiting. An error shows in the
 * drawer, which stays open.
 */
export function AnswerDrawer({ job, id, title, card, place, onClose, onChanged }) {
  const items = useItems(id);
  const [error, setError] = useState("");
  const [confirmStop, setConfirmStop] = useState(false);
  const steps = recentSteps(items, RECENT);
  const done = () => {
    onChanged();
    onClose();
  };
  const stop = () =>
    stopJob(id)
      .then(done)
      .catch((e) => {
        setError(e.message);
        setConfirmStop(false);
      });
  const pending = job?.state === "waiting" ? job.pending : null;
  // A split to keep: the bundle's drafted parts, when the confirm is draft's or revise's.
  const splitParts =
    pending?.kind === "confirm" && (job.command === "draft" || job.command === "revise")
      ? (card?.bundle.parts ?? []).filter((p) => p.file)
      : [];
  return (
    <aside
      className="answer-drawer"
      role="dialog"
      aria-label={title}
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
    >
      <header>
        <div className="heading">
          <h3>{title}</h3>
          <button type="button" className="link small" onClick={onClose}>
            Close
          </button>
        </div>
        <p className="muted small drawer-meta">
          {[
            card && bundleTitle(card.bundle),
            place,
            job?.waitingSince != null && `waiting ${duration(Date.now() - job.waitingSince)}`,
            job && `$${(job.cost ?? 0).toFixed(2)}`,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </header>
      {!pending && <p className="muted">This job is no longer waiting for you.</p>}
      {pending?.kind === "questions" && (
        <DrawerQuestions
          key={pending.questions.join("\n")}
          id={id}
          command={job.command}
          questions={pending.questions}
          onAnswered={done}
          setError={setError}
        />
      )}
      {splitParts.length > 1 && <SplitSummary parts={splitParts} reason={splitReason(items)} />}
      {pending?.kind === "confirm" && (
        <Confirm
          key={pending.question}
          item={{ question: pending.question, fallback: pending.fallback }}
          id={id}
          onAnswered={done}
        />
      )}
      <ErrorNote message={error} onDismiss={() => setError("")} />
      <details className="recent-steps">
        <summary>What Claude has done so far</summary>
        {steps.length ? (
          // Items only append, so an item's place among them keys it.
          steps.map((item) => <Step key={items.indexOf(item)} item={item} />)
        ) : (
          <p className="muted small">Nothing yet.</p>
        )}
      </details>
      <div className="buttons">
        <button type="button" onClick={onClose}>
          Later
        </button>
        {job &&
          job.state !== "done" &&
          (confirmStop ? (
            <>
              <button type="button" className="danger" onClick={stop}>
                Stop it{job.command === "build" ? " (the worktree stays)" : ""}
              </button>
              <button type="button" onClick={() => setConfirmStop(false)}>
                Keep it running
              </button>
            </>
          ) : (
            <button type="button" className="danger" onClick={() => setConfirmStop(true)}>
              Stop job
            </button>
          ))}
      </div>
    </aside>
  );
}
