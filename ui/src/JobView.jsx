import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { postAnswers, stopJob } from "./answer.mjs";
import { eventsUrl } from "./api.mjs";
import { bundleTitle, namesPart } from "./board.mjs";
import { ErrorNote } from "./ErrorNote.jsx";
import { displayItems, isAtBottom, jumpLabel, steps } from "./events.mjs";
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
import { routeHash } from "./route.mjs";
import { useSources } from "./Work.jsx";
import { bundles, findBundle } from "./work.mjs";

/**
 * Where a job belongs: Bundles › its bundle › its part (no part for draft or
 * revise, which name the whole bundle). While the bundles load, or when none
 * is found, the bundle crumb is the job's ref. The part reads `part 4`, or
 * `#12` for a bundle of one part (partName).
 */
function Breadcrumb({ job, bundle, part }) {
  const crumb = bundle ? partName(bundle, part) : null;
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
 * The job's status chip (its state and time, kept current while it has not
 * ended, with the start time in its title), its cost so far and its model.
 * The chip reads `running 3m`, `waiting for you`, `exit 0 · took 5m · 2m ago`
 * or `stopped · …`, with a build's terminal state after it. The model is the
 * job's `--model`, else the one its session's `system`/`init` event reports
 * (jobModel), and "default model" until then or for a job that runs no session.
 */
function JobMeta({ job, model }) {
  const [now, setNow] = useState(() => Date.now());
  const ended = job.state === "done";
  useEffect(() => {
    if (ended) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ended]);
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
 * The job's actions: Stop (after a second click) while it runs, Run again
 * once it has ended, Copy command, and a link to its bundle.
 *
 * Stop (POST /api/jobs/:id/stop) kills a running or waiting job's session or
 * check and drops a question it waits on; the job ends with exit code 130, as
 * for Ctrl-C, and a stopped build writes no run record and leaves its worktree
 * and branch for `--force` to clear. Run again starts the same command with
 * the same options, staying on this page while the new job appears in the
 * Jobs list. Copy command copies the command line that runs it at a terminal
 * (`pnpm exec zymase build 12 --post`); the header shows the command only
 * behind it. "Open its bundle" opens `#/bundle/<ref>`.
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
  const again = () =>
    onStart({
      command: job.command,
      target: job.target,
      ...(job.command === "revise" ? { comment: job.comment } : {}),
      opts: job.opts,
    }).catch((e) => setError(e.message));
  const copy = () =>
    navigator.clipboard
      .writeText(job.commandLine)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      })
      .catch((e) => setError(`could not copy: ${e.message}`));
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
          <button type="button" onClick={again}>
            Run again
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
      <ErrorNote message={error} onDismiss={() => setError("")} />
    </>
  );
}

/**
 * One job: its events, followed until it exits, and its questions when it waits.
 * Steps, the default view, lists them in plain words with their times (the
 * newest marked live while the job runs); Raw log lists them as the terminal
 * printed them. Either view scrolls under the header like a terminal: while it is at the bottom
 * it follows new output; scrolled up, it holds still and a button counts the
 * items since then and jumps back.
 *
 * Steps (events.mjs steps()) lists each tool call (`Read lib/packet.mjs`,
 * `Edited …`, `Wrote …`, `Searched "SECTION_ORDER" in lib`, `Listed
 * **\/*.mjs`, `Ran pnpm test`, paths relative to the session's checkout),
 * which opens to its input and result and shows `…` until its result arrives,
 * `Thinking` for the session's thinking, its prose, the command's own lines,
 * each session turn's cost (`Session turn ended: $0.42`) and the exit (`Exited
 * with 0`), each with its time since the job started (`+1m`) from `at` on each
 * event of GET /api/jobs/:id/events. A `check` or `post` job runs no session,
 * so its steps are its lines and its exit. Raw log shows the session's text as
 * prose, each tool call as one line as the terminal prints it (`Bash pnpm
 * test`), the command's lines, each turn's cost and the exit code.
 *
 * The header stays at the top: the breadcrumb, the job's name (jobName:
 * `Check part 4`, `Build #12`, `Draft <bundle title>`, or the target's file
 * name or issue when no bundle is found), one muted line saying what this
 * kind of job does and changes (jobPurpose), the status chip, cost and model,
 * and the actions. Opening a job starts at its latest output; "Jump to
 * latest" counts each line, prose block, tool call, cost or question as one
 * item, and says so while a question is waiting (jumpLabel).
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

  // The bundles, loaded again when the job's state changes, to name its bundle and part.
  const { sources } = useSources(job ? `${job.id}:${job.state}` : "");
  const bundle = sources && job?.ref ? findBundle(bundles(sources), job.ref) : undefined;
  const part = bundle && job ? bundle.parts.find((p) => namesPart(job, p)) : undefined;
  const model = useMemo(() => (job ? jobModel(job, events) : null), [job, events]);

  const [view, setView] = useState("steps");
  const startedAt = job?.startedAt ?? events.find(Boolean)?.at ?? 0;
  const items = useMemo(() => {
    const known = events.filter(Boolean);
    return view === "steps" ? steps(known, { startedAt }) : displayItems(known);
  }, [events, view, startedAt]);
  const live = job?.state === "running";
  const show = (next) => {
    setView(next);
    // The other view's list is new: start it at its end, all seen.
    setAtBottom(true);
  };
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
        <Breadcrumb job={job} bundle={bundle} part={part} />
        <h2>{job ? jobName(job, bundle, part) : `job ${id}`}</h2>
        {job && <p className="muted purpose">{jobPurpose(job.command)}</p>}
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
            className={view === "steps" ? "active" : ""}
            aria-pressed={view === "steps"}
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
        </div>
      </header>
      <div className="log">
        <div className={`items ${view}`} ref={paneRef} onScroll={onScroll}>
          {keyed.map(({ item, key }, i) =>
            view === "steps" ? (
              <Step
                key={key}
                step={item}
                live={live && i === keyed.length - 1}
                id={id}
                onAnswered={onChanged}
              />
            ) : (
              <Item key={key} item={item} id={id} onAnswered={onChanged} />
            ),
          )}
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

/**
 * One of steps()'s steps: its time since the job started and its text; a tool
 * call opens to its input and result, and a question shows as in the raw log.
 * The live step, the newest while the job runs, is marked.
 */
function Step({ step, live, id, onAnswered }) {
  if (step.kind === "questions" || step.kind === "confirm")
    return <Item item={step} id={id} onAnswered={onAnswered} />;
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
 * Draft's or revise's questions: one field each; an empty one keeps the draft's guess.
 * A waiting question shows at the bottom of the log, after the newest output,
 * with the first field focused; the same form shows in Steps and in Raw log,
 * and an answered one stays where it was asked in either. Fields are numbered
 * `i/n`. An empty field keeps the guess, as Enter does at the terminal; "Keep
 * the rest" is Ctrl-D; Cmd-Enter or Ctrl-Enter in any field submits. With
 * `--no-ask` (the "ask" box off) the job prints its questions instead.
 */
function Questions({ questions, id, onAnswered }) {
  const [answers, setAnswers] = useState(() => questions.map(() => ""));
  const [error, setError] = useState("");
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
    try {
      await postAnswers(id, { answers: given });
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
      <p className="muted">
        An empty answer keeps the draft's guess. ⌘-Enter or Ctrl-Enter submits.
      </p>
      {questions.map((q, i) => (
        <label key={q}>
          <span>
            {i + 1}/{questions.length} {q}
          </span>
          <textarea
            rows={2}
            ref={i === 0 ? first : undefined}
            onKeyDown={onKeyDown}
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
      <ErrorNote message={error} onDismiss={() => setError("")} />
    </form>
  );
}

/**
 * A yes-or-no question (`item`: { question, fallback }), with its default
 * picked out and focused; also the answer drawer's (AnswerDrawer.jsx). Draft
 * asks one to keep a split, and post one to post every part of a split.
 */
export function Confirm({ item, id, onAnswered }) {
  const [error, setError] = useState("");
  const fallback = useRef(null);
  useEffect(() => fallback.current?.focus({ preventScroll: true }), []);
  const send = async (yes) => {
    try {
      await postAnswers(id, { confirm: yes });
      onAnswered();
    } catch (e) {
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
          onClick={() => send(true)}
        >
          Yes{item.fallback ? " (default)" : ""}
        </button>
        <button
          type="button"
          ref={item.fallback ? undefined : fallback}
          className={item.fallback ? "" : "primary"}
          onClick={() => send(false)}
        >
          No{item.fallback ? "" : " (default)"}
        </button>
      </div>
      <ErrorNote message={error} onDismiss={() => setError("")} />
    </div>
  );
}
