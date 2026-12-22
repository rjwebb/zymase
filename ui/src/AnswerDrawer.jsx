import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { recentSteps, stopJob } from "./answer.mjs";
import { eventsUrl } from "./api.mjs";
import { bundleTitle } from "./board.mjs";
import { ErrorNote } from "./ErrorNote.jsx";
import { displayItems } from "./events.mjs";
import { Confirm, Questions } from "./JobView.jsx";
import { duration } from "./jobs.mjs";

/** How many of the job's prose and tool items "What the session has done so far" shows. */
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
 * is the card's cardPlace() ("draft", "posted as #12"); the header also has
 * the bundle, how long it has waited (`waitingSince`) and its cost so far. A
 * yes-or-no question has Yes and No (Confirm). "What the session
 * has done so far", collapsed at first, lists the job's last RECENT prose and
 * tool steps. Send answers and continue (Questions), a confirm's Yes
 * or No, and Stop job
 * (after a second click: "Stop it", or "Stop it (the worktree stays)" for a
 * build, / "Keep it running") post, then call `onChanged` (refreshing the job
 * list, so the card's amber border goes at once) and close; Later and Escape
 * ask before discarding typed answers and leave the job waiting. An error shows in the
 * drawer, which stays open.
 */
export function AnswerDrawer({ job, id, title, card, place, onClose, onChanged }) {
  const items = useItems(id);
  const dialog = useRef(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element.open) element.showModal();
  }, []);
  const [dirty, setDirty] = useState(false);
  const close = () => {
    if (!dirty || window.confirm("Discard your unsent answers? The job will keep waiting."))
      onClose();
  };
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
  return (
    <dialog
      ref={dialog}
      className="answer-drawer"
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <header>
        <div className="heading">
          <h3>{title}</h3>
          <button type="button" className="link small" onClick={close}>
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
        <Questions
          drawer
          key={pending.questions.join("\n")}
          id={id}
          questions={pending.questions}
          onAnswered={done}
          onDirty={setDirty}
        />
      )}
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
        <summary>What the session has done so far</summary>
        {steps.length ? (
          // Items only append, so an item's place among them keys it.
          steps.map((item) => <Step key={items.indexOf(item)} item={item} />)
        ) : (
          <p className="muted small">Nothing yet.</p>
        )}
      </details>
      <div className="buttons">
        <button type="button" onClick={close}>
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
    </dialog>
  );
}
