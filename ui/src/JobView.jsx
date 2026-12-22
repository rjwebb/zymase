import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { postAnswers, questionOptions, questionsWording, stopJob, withOption } from "./answer.mjs";
import { eventsUrl } from "./api.mjs";
import { bundleTitle, namesPart } from "./board.mjs";
import { setDirty } from "./dirty.mjs";
import { ErrorNote } from "./ErrorNote.jsx";
import { displayItems, isAtBottom, jumpLabel, latestDraft, steps } from "./events.mjs";
import {
  duration,
  failed,
  jobModel,
  jobName,
  jobPurpose,
  jobStatus,
  partName,
  startedLabel,
} from "./jobs.mjs";
import { Markdown } from "./Markdown.jsx";
import { routeHash } from "./route.mjs";
import { useSources } from "./Work.jsx";
import { bundles, findBundle } from "./work.mjs";

/**
 * Where a job belongs: Bundles › its bundle › its issue, such as `Bundles ›
 * <bundle title> › #12` (no issue for draft or revise, which name the whole
 * bundle, nor for a packet not posted yet). While the bundles load, or when
 * none is found, the bundle crumb is the job's ref.
 */
function Breadcrumb({ job, bundle, part }) {
  const crumb = bundle ? partName(part) : null;
  return (
    <nav className="crumbs" aria-label="Breadcrumb">
      <a href={routeHash({ screen: "bundles" })}>Bundles</a>
      {job?.ref && (
        <>
          <span className="sep"> › </span>
          <a href={routeHash({ screen: "bundle", key: job.ref })}>
            {bundle ? bundleTitle(bundle) : job.ref}
          </a>
        </>
      )}
      {crumb && (
        <>
          <span className="sep"> › </span>
          <span>{crumb}</span>
        </>
      )}
    </nav>
  );
}

/**
 * The job's status chip (its state and time, jobStatus(), then a build's
 * terminal state; kept current while it has not ended, with the date and time
 * it started in its title), its cost so far and its model (jobModel(): its
 * `--model`, else its session's `system`/`init` event's, else "default model").
 */
function JobMeta({ job, model }) {
  // App polls the job list every 1.5s, keeping relative times current even after exit.
  const now = Date.now();
  const chip = `chip ${job.state}${failed(job) ? " failed" : ""}${job.stopped ? " stopped" : ""}`;
  return (
    <p className="job-meta">
      <span className={chip} title={startedLabel(job)}>
        {jobStatus(job, Math.max(now, job.endedAt ?? 0))}
        {job.terminal ? ` · ${job.terminal}` : ""}
      </span>
      <span className="cost" title="the cost so far">
        ${(job.cost || 0).toFixed(2)}
      </span>
      <span className="model" title="the model">
        {model ?? "default model"}
      </span>
    </p>
  );
}

/**
 * The job's actions: Stop (after a second click) while it runs or waits, Run
 * again once it has ended, Copy command, and a link to its bundle.
 *
 * Stop (POST /api/jobs/:id/stop): the server kills its running session or
 * check, drops a question it waits on, and ends it with exit code 130, as for
 * Ctrl-C; a stopped build writes no run record and leaves its worktree and
 * branch, for `--force` to clear. Run again starts the same command with the
 * same options (and a revise's comment). The new job is linked here so
 * the user can follow it or continue reading the original log. Copy command copies the command line that
 * runs it at a terminal (`pnpm exec zymase build 12 --post`), which the page
 * shows nowhere else. "Open its bundle" opens `#/bundle/<ref>`.
 */
function JobActions({ job, onChanged, onStart }) {
  const [confirmStop, setConfirmStop] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const stop = () =>
    stopJob(job.id)
      .then(onChanged)
      .catch((e) => setError(e.message))
      .finally(() => setConfirmStop(false));
  const [starting, setStarting] = useState(false);
  const [rerun, setRerun] = useState(null);
  const again = async () => {
    setStarting(true);
    setError("");
    try {
      const next = await onStart({
        command: job.command,
        target: job.target,
        ...(job.command === "revise" ? { comment: job.comment } : {}),
        opts: job.opts,
      });
      setRerun(next.id);
    } catch (e) {
      setError(e.message);
    } finally {
      setStarting(false);
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(job.commandLine);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setError(`Copy unavailable. Select the command here to copy it manually. ${job.commandLine}`);
    }
  };
  return (
    <>
      <div className="buttons">
        {job.state !== "done" &&
          (job.stopping ? (
            <button type="button" className="danger" disabled>
              Stopping…
            </button>
          ) : confirmStop ? (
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
              Stop…
            </button>
          ))}
        {job.state === "done" && (
          <button type="button" disabled={starting} onClick={again}>
            {starting ? "Starting…" : "Run again"}
          </button>
        )}
        {job.commandLine && (
          <button type="button" onClick={copy} title={job.commandLine}>
            {copied ? "Copied" : "Copy command"}
          </button>
        )}
        {job.ref && (
          <a className="button" href={routeHash({ screen: "bundle", key: job.ref })}>
            Open its bundle
          </a>
        )}
      </div>
      {rerun && (
        <p role="status">
          Started another run. <a href={routeHash({ screen: "job", id: rerun })}>View new job</a>
        </p>
      )}
      <ErrorNote message={error} onDismiss={() => setError("")} />
    </>
  );
}

/**
 * One job: its events, followed until it exits, and its questions when it waits.
 * Steps, the default view, lists them in plain words with their times (the
 * newest marked live while the job runs); Raw log lists them as the terminal
 * printed them; a "Steps | Raw log" toggle under the header picks one. The
 * times come from `at` on each event of GET /api/jobs/:id/events. The header
 * (breadcrumb, name, purpose line, status chip, cost, model, actions) stays at
 * the top, and either view scrolls under it like a terminal or a chat: opening
 * a job starts at its latest output, and while it is at the bottom it follows
 * new output; scrolled up, it holds still and "Jump to latest" counts the
 * items since then (jumpLabel(), which also says when a question is waiting)
 * and takes you back down, following again.
 *
 * A draft or revise job gets a third view, Draft, once its session has begun
 * to write its answer: the newest draft so far (latestDraft()) as Markdown,
 * each packet's after the other, with a note while the job runs that it is
 * still being written. It is chosen from the toggle and never opened by
 * itself, and it stays where the reader scrolled it as the draft fills in.
 */
export function JobView({ id, job, loaded, onChanged, onStart }) {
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
    // A job cleared from the list, or gone with a restarted server, answers 404 once.
    source.onerror = () => {
      if (source.readyState === EventSource.CLOSED) source.close();
    };
    return () => source.close();
  }, [id]);

  // The bundles, loaded again when the job's state changes, to name its bundle and issue.
  const { sources } = useSources(job ? `${job.id}:${job.state}` : "");
  const bundle = sources && job?.ref ? findBundle(bundles(sources), job.ref) : undefined;
  const part = bundle && job ? bundle.parts.find((p) => namesPart(job, p)) : undefined;
  const model = useMemo(() => (job ? jobModel(job, events) : null), [job, events]);

  const [view, setView] = useState("steps");
  const startedAt = job?.startedAt ?? events.find(Boolean)?.at ?? 0;
  const items = useMemo(() => {
    const known = events.filter(Boolean);
    return view === "raw" ? displayItems(known) : steps(known, { startedAt });
  }, [events, view, startedAt]);
  const drafting = job?.command === "draft" || job?.command === "revise";
  // Keyed by the packet's place in the answer, which it keeps; its title changes as it is written.
  const drafts = useMemo(() => {
    const latest = drafting ? latestDraft(events) : null;
    return latest?.map(({ text }, i) => ({ text, key: `draft-${i + 1}` }));
  }, [drafting, events]);
  // The Draft view, unless its job has left the list, which leaves Steps.
  const showDraft = view === "draft" && Boolean(drafts);
  const live = job?.state === "running";
  const show = (next) => {
    setView(next);
    // The other view's list is new: start it at its end, all seen.
    setAtBottom(true);
  };
  // Questions have the same kind and ordinal in both views. Use the same
  // Item component and key so switching views keeps unsent answers intact.
  // Tool calls can be pending in parallel and need distinct keys too.
  const counts = {};
  const keyed = items.map((item) => {
    counts[item.kind] = (counts[item.kind] ?? 0) + 1;
    return { item, key: `${item.kind}-${counts[item.kind]}` };
  });
  const last = items.at(-1);
  const waiting = last?.pending && (last.kind === "questions" || last.kind === "confirm");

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
        <Breadcrumb job={job} bundle={bundle} part={part} />
        <h2>{job ? jobName(job, bundle, part) : `job ${id}`}</h2>
        {job && <p className="muted purpose">{jobPurpose(job.command, job.opts)}</p>}
        {job?.comment && <p className="muted comment">Comment: "{job.comment}"</p>}
        {job && <JobMeta job={job} model={model} />}
        {job && <JobActions job={job} onChanged={onChanged} onStart={onStart} />}
        {loaded && !job && (
          <p className="muted">
            This job is no longer in the list: it was cleared, or the server restarted.
          </p>
        )}
        <div className="view-toggle">
          <button
            type="button"
            className={view !== "raw" && !showDraft ? "active" : ""}
            aria-pressed={view !== "raw" && !showDraft}
            onClick={() => show("steps")}
          >
            Steps
          </button>
          <button
            type="button"
            className={view === "raw" ? "active" : ""}
            aria-pressed={view === "raw"}
            onClick={() => show("raw")}
          >
            Raw log
          </button>
          {drafts && (
            <button
              type="button"
              className={showDraft ? "active" : ""}
              aria-pressed={showDraft}
              onClick={() => show("draft")}
            >
              Draft
            </button>
          )}
        </div>
      </header>
      <div className="log">
        {showDraft && (
          <div className="items">
            {live && (
              <p className="muted">
                Being written: this is the session's answer so far; the draft file is written when
                it is done.
              </p>
            )}
            {drafts.map(({ text, key }) => (
              <Markdown key={key} text={text} className="draft-part" />
            ))}
          </div>
        )}
        {/* Hidden, not removed, under the Draft view, so unsent answers stay. */}
        <div
          className={`items ${view === "raw" ? "raw" : "steps"}`}
          hidden={showDraft}
          ref={paneRef}
          onScroll={onScroll}
        >
          {keyed.map(({ item, key }, i) =>
            view !== "raw" && item.kind !== "questions" && item.kind !== "confirm" ? (
              <Step key={key} step={item} live={live && i === keyed.length - 1} />
            ) : (
              <Item key={key} item={item} id={id} onAnswered={onChanged} />
            ),
          )}
          {!items.length && (!loaded || job) && (
            <p className="muted">
              {job?.state === "running" ? "Waiting for output…" : "Loading log…"}
            </p>
          )}
        </div>
        {!atBottom && !showDraft && (
          <button type="button" className={`jump ${waiting ? "waiting" : ""}`} onClick={jump}>
            {jumpLabel(items.length - seen, waiting)}
          </button>
        )}
      </div>
    </section>
  );
}

/**
 * One of steps()'s steps: its time since the job started (`+1m`) and its
 * text; a tool call opens to its input and result, showing `…` until its
 * result arrives, and a question shows as in the raw log.
 * The live step, the newest while the job runs, is marked.
 */
function Step({ step, live }) {
  const className = `step ${step.kind}${step.failed ? " failed" : ""}${
    step.kind === "exit" ? (step.code === 0 ? " ok" : " failed") : ""
  }${live ? " live" : ""}`;
  const when = (
    <span className="offset">{step.offset === null ? "" : `+${duration(step.offset)}`}</span>
  );
  const marker = live && (
    <span className="live-marker" title="the step running now">
      live
    </span>
  );
  if (step.kind === "tool")
    return (
      <details className={`tool ${className}`}>
        <summary>
          {when}
          <span className="text">
            {step.text}
            {step.pending ? " …" : ""}
          </span>
          {marker}
        </summary>
        <pre>{JSON.stringify(step.input, null, 2)}</pre>
        {step.result !== null && <pre className="result">{step.result}</pre>}
      </details>
    );
  return (
    <div className={className}>
      {when}
      <span className="text">{step.text}</span>
      {marker}
    </div>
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
      if (item.stopped) return <p className="answered">The job was stopped before an answer.</p>;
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
      if (item.stopped)
        return (
          <p className="answered">
            <strong>{item.question}</strong> stopped before an answer
          </p>
        );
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

/**
 * Draft's or revise's questions, at the bottom of the log after the newest
 * output (the same form in Steps and Raw log; an answered one stays where it
 * was asked), with the first field focused. One field per question, numbered
 * `i/n`. An empty field keeps the draft's guess, as Enter does at the
 * terminal. The answer drawer and the log share the same options and
 * submit shortcut. "Keep the rest" in the log is the terminal's Ctrl-D.
 * Ask before discarding any answers below a gap. The job's "ask the
 * questions here" box off (`--no-ask`) prints the questions instead, as at the
 * terminal.
 */
export function Questions({ questions, id, onAnswered, drawer = false, onDirty }) {
  const [answers, setAnswers] = useState(() => questions.map(() => ""));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const wording = questionsWording();
  const dirty = answers.some((answer) => answer.trim().length);
  useEffect(() => {
    const key = `answers:${id}`;
    setDirty(key, dirty);
    onDirty?.(dirty);
    return () => {
      setDirty(key, false);
      onDirty?.(false);
    };
  }, [id, dirty, onDirty]);
  const setAnswer = (index, value) =>
    setAnswers(answers.map((answer, i) => (i === index ? value : answer)));
  const first = useRef(null);
  useEffect(() => first.current?.focus({ preventScroll: true }), []);
  // Cmd-Enter or Ctrl-Enter sends the answers from any field; Enter alone starts a new line.
  const onKeyDown = (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      e.currentTarget.form?.requestSubmit();
    }
  };
  const send = async (given) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await postAnswers(id, { answers: given });
      onAnswered();
    } catch (e) {
      setBusy(false);
      setError(e.message);
    }
  };
  // Like Ctrl-D at the terminal: the answers up to the first empty field, and guesses after it.
  const keepRest = () => {
    const first = answers.findIndex((a) => !a.trim());
    if (
      first >= 0 &&
      answers.slice(first).some((a) => a.trim()) &&
      !window.confirm(
        "Discard the answers after the first blank field and use the draft’s guesses instead?",
      )
    )
      return;
    send(first < 0 ? answers : answers.map((a, i) => (i < first ? a : "")));
  };
  return (
    <form
      className={drawer ? "drawer-questions" : "questions"}
      onSubmit={(e) => {
        e.preventDefault();
        send(answers);
      }}
    >
      {!drawer && <h3>Questions for you</h3>}
      <p className="muted small drawer-note">{wording.note} ⌘-Enter or Ctrl-Enter submits.</p>
      {questions.map((q, i) => {
        const options = wording.options ? questionOptions(q) : [];
        const field = `answer-${id}-${i}`;
        return (
          <div key={field} className="drawer-question">
            <label htmlFor={field}>
              {i + 1}/{questions.length} {q}
            </label>
            {options.length > 0 && (
              <div className="answer-options">
                {options.map((o) => (
                  <button
                    key={o.label}
                    type="button"
                    className="answer-option"
                    disabled={busy}
                    onClick={() => setAnswer(i, withOption(answers[i], o.label))}
                  >
                    {o.text === o.label ? o.label : `(${o.label}) ${o.text}`}
                  </button>
                ))}
              </div>
            )}
            <textarea
              id={field}
              className="drawer-answer"
              rows={2}
              disabled={busy}
              ref={i === 0 ? first : undefined}
              onKeyDown={onKeyDown}
              value={answers[i]}
              onChange={(e) => setAnswer(i, e.target.value)}
            />
          </div>
        );
      })}
      <div className="buttons">
        <button type="submit" className="primary" disabled={busy}>
          {busy ? "Sending…" : "Send answers and continue"}
        </button>
        {!drawer && (
          <button type="button" disabled={busy} onClick={keepRest}>
            Keep the rest
          </button>
        )}
      </div>
      <ErrorNote message={error} onDismiss={() => setError("")} />
    </form>
  );
}

/**
 * A yes-or-no question (`item`: { question, fallback }): Yes and No buttons, the default picked
 * out and focused, either one answering at once; also the answer drawer's
 * (AnswerDrawer.jsx).
 */
export function Confirm({ item, id, onAnswered }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const fallback = useRef(null);
  useEffect(() => fallback.current?.focus({ preventScroll: true }), []);
  const send = async (yes) => {
    setBusy(true);
    try {
      await postAnswers(id, { confirm: yes });
      onAnswered();
    } catch (e) {
      setBusy(false);
      setError(e.message);
    }
  };
  return (
    <div className="questions">
      <h3>{item.question}</h3>
      <div className="buttons">
        <button
          type="button"
          ref={item.fallback ? fallback : undefined}
          className={item.fallback ? "primary" : ""}
          disabled={busy}
          onClick={() => send(true)}
        >
          Yes{item.fallback ? " (default)" : ""}
        </button>
        <button
          type="button"
          ref={item.fallback ? undefined : fallback}
          className={item.fallback ? "" : "primary"}
          disabled={busy}
          onClick={() => send(false)}
        >
          No{item.fallback ? "" : " (default)"}
        </button>
      </div>
      <ErrorNote message={error} onDismiss={() => setError("")} />
    </div>
  );
}
