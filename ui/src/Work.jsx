import { useCallback, useEffect, useRef, useState } from "react";
import { AnswerDrawer } from "./AnswerDrawer.jsx";
import { answerLabel, drawerTitle, firstWaiting } from "./answer.mjs";
import {
  api,
  archiveBundle,
  bundleRecords,
  imagesPath,
  imageUrl,
  refreshGithub,
  upload,
  watchGithub,
} from "./api.mjs";
import {
  blockerPlan,
  board,
  bundleTitle,
  COLUMN_TITLES,
  COLUMNS,
  cardPlace,
  dropStep,
  nextAction,
  splitParts,
  stepPlan,
  waitingCount,
} from "./board.mjs";
import { setDirty } from "./dirty.mjs";
import { ErrorNote } from "./ErrorNote.jsx";
import { Markdown } from "./Markdown.jsx";
import { NEW_IDEA_HINT, NEW_IDEA_PROMPT, newIdeaCopy, newIdeaKey } from "./new-idea.mjs";
import { initialValues, jobOpts, workFields } from "./options.mjs";
import { blockedWarnings, draftSummary, partNote, postSpec, reviewing } from "./review.mjs";
import { routeHash } from "./route.mjs";
import { reviseTarget } from "./targets.mjs";
import { createdUpdated, dateTime } from "./time.mjs";
import { archiveTargetOf, bundles, draftLabel, findBundle, imagesFromIssue } from "./work.mjs";

/** The image types an upload takes, as the server checks them. */
const IMAGE_ACCEPT = "image/png,image/jpeg,image/gif,image/webp";

/** What an uploaded image is for, said beside every upload input. */
const IMAGE_NOTE =
  "Images are references for drafting and revising only; they are not uploaded to GitHub.";

/**
 * An idea's or a draft's images (`path`: its images route) as thumbnails,
 * each opening at full size. Unless `readOnly`, each has Remove, and "Add
 * images" uploads more, with IMAGE_NOTE beside it; `note` is said instead
 * when read-only. `version` reads the list again; `onChanged` is called after
 * an upload or a removal. Errors go to `setError`.
 *
 * Shown under a local idea's text and in each open part with a draft. Uploads
 * take PNG, JPEG, GIF or WebP, at most 10 MB each and 10 per idea or draft; a
 * refused file shows as an error and adds none of the files picked with it.
 * A later part of a split shows its first part's images, which every part
 * shares. Draft copies an idea's images beside its draft, and draft and revise
 * show a draft's images to their session; they are not uploaded to GitHub, so
 * they reach neither the posted issue nor the build session. A draft of a
 * GitHub issue (`<n>.md`, `<n>-<m>.md`, imagesFromIssue) takes no uploads, as
 * `zymase draft <issue> --force` downloads its images again: its images show
 * with no Remove or "Add images" and a line saying they come from the issue.
 * An archived bundle's images are read-only.
 */
function Images({ path, readOnly = false, note = "", version, onChanged, setError }) {
  const [images, setImages] = useState(null);
  // Bumped on each change, so a re-added image-1.png is not shown from the cache.
  const [stamp, setStamp] = useState(0);
  const [busy, setBusy] = useState(false);

  // A job that waits or ends (a new `version`) may have copied images in: read the list again,
  // with the version in the URL so no cached list is taken.
  useEffect(() => {
    api(`${path}?v=${version}`)
      .then((data) => {
        setImages(data.images);
        setStamp((s) => s + 1);
      })
      .catch((e) => setError(e.message));
  }, [path, version, setError]);

  const change = async (doIt) => {
    setBusy(true);
    try {
      setImages(await doIt());
      setStamp((s) => s + 1);
      onChanged?.();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const add = (event) => {
    const files = [...event.target.files];
    event.target.value = "";
    if (files.length) change(() => upload(path, files));
  };
  const remove = (name) =>
    change(
      async () => (await api(`${path}/${encodeURIComponent(name)}`, { method: "DELETE" })).images,
    );

  if (!images || (readOnly && !images.length && !note)) return null;
  return (
    <div className="images">
      {images.length > 0 && (
        <ul className="thumbs">
          {images.map((image) => (
            <li key={image.name}>
              <a href={imageUrl(image.url, stamp)} target="_blank" rel="noreferrer">
                <img src={imageUrl(image.url, stamp)} alt={image.name} />
              </a>
              {!readOnly && (
                <button
                  type="button"
                  className="small"
                  disabled={busy}
                  onClick={() => remove(image.name)}
                  aria-label={`Remove ${image.name}`}
                >
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {readOnly ? (
        note && <p className="muted small">{note}</p>
      ) : (
        <div className="add-images">
          <label>
            Add images{" "}
            <input type="file" accept={IMAGE_ACCEPT} multiple disabled={busy} onChange={add} />
          </label>
          <p className="muted small">{IMAGE_NOTE}</p>
        </div>
      )}
    </div>
  );
}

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

/**
 * When GitHub says an issue or PR was opened and last updated, or nothing
 * when neither is known.
 */
function GithubTimes({ createdAt, updatedAt }) {
  const text = createdUpdated(createdAt, updatedAt);
  return text ? <span className="muted small time"> {text}</span> : null;
}

/**
 * A part's issue, linked when its URL is known, with when it was opened and
 * last updated, or "not posted".
 */
function Issue({ part }) {
  if (!part.issue) return <span className="muted">not posted</span>;
  return (
    <>
      {part.issueUrl ? (
        <a href={part.issueUrl} target="_blank" rel="noreferrer">
          #{part.issue}
        </a>
      ) : (
        <span>#{part.issue}</span>
      )}
      <GithubTimes createdAt={part.issueCreatedAt} updatedAt={part.issueUpdatedAt} />
    </>
  );
}

/**
 * A part's PR: #number linking to it, with when it was opened and last
 * updated, and its state as a badge.
 */
function PrCell({ pr }) {
  if (!pr) return null;
  return (
    <span className="pr">
      <a href={pr.url} target="_blank" rel="noreferrer">
        #{pr.number}
      </a>
      <GithubTimes createdAt={pr.createdAt} updatedAt={pr.updatedAt} />{" "}
      <span className={`badge pr-${pr.state}`}>{pr.state}</span>
    </span>
  );
}

/**
 * A part's latest run (state, reasons, cost, when it finished) and its PR, or
 * the search for the run branch's PRs when no PR was found.
 */
function RunCell({ run, pr }) {
  if (!run) return pr ? <PrCell pr={pr} /> : null;
  return (
    <span className="run">
      <span className={`state ${run.state}`}>{run.state}</span>
      {run.reasons.length > 0 && <span className="muted"> {run.reasons.join("; ")}</span>}
      <span> ${Number(run.cost).toFixed(2)}</span>
      {run.finishedAt != null && (
        <span className="muted small time"> run finished {dateTime(run.finishedAt)}</span>
      )}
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

/**
 * A bundle's idea in one line: a local idea's first line, or its issue. With
 * `href` (the bundle's view) the title is a link to it; an issue's #n still
 * links to GitHub, and an issue with no title links its #n's text.
 */
function IdeaCell({ idea, href }) {
  const title = (text, className) =>
    href ? (
      <a href={href} className={className}>
        {text}
      </a>
    ) : (
      <span className={className}>{text}</span>
    );
  if (!idea) return title("no idea", "muted");
  if (idea.kind === "local") return title(idea.title);
  return (
    <span>
      {idea.url ? (
        <a href={idea.url} target="_blank" rel="noreferrer">
          #{idea.number}
        </a>
      ) : (
        `#${idea.number}`
      )}
      <GithubTimes createdAt={idea.createdAt} updatedAt={idea.updatedAt} />
      {idea.title ? <> {title(idea.title)}</> : href ? <> {title(`#${idea.number}`)}</> : ""}
    </span>
  );
}

/**
 * A form's option fields (ui/src/options.mjs): ticks first, then model and
 * effort (dropdowns of the field's choices), budget and repairs under "Options".
 * `extra` adds to a tick's label. The fields are the options `zymase
 * <subcommand>` takes, starting at the CLI's defaults. The model dropdown has
 * the claude CLI's aliases (default model, fable, opus, sonnet, haiku) and the
 * effort dropdown its effort levels (default effort, low, medium, high, xhigh,
 * max); "default model" and "default effort" send no `--model` or `--effort`.
 */
function OptionFields({ fields, values, setValues, extra = {} }) {
  const set = (name, value) => setValues({ ...values, [name]: value });
  const input = (f) =>
    f.kind === "bool" ? (
      <label key={f.name} className="check">
        <input
          type="checkbox"
          checked={Boolean(values[f.name])}
          onChange={(e) => set(f.name, e.target.checked)}
        />
        <span>
          {f.label}
          {extra[f.name] ?? ""}
        </span>
      </label>
    ) : f.kind === "select" ? (
      <label key={f.name} className="short">
        <span>{f.label}</span>
        <select value={String(values[f.name])} onChange={(e) => set(f.name, e.target.value)}>
          {(f.choices ?? []).map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
      </label>
    ) : (
      <label key={f.name} className="short">
        <span>{f.label}</span>
        <input value={String(values[f.name])} onChange={(e) => set(f.name, e.target.value)} />
      </label>
    );
  const more = fields.filter((f) => f.more);
  return (
    <>
      {fields.filter((f) => !f.more).map(input)}
      {more.length > 0 && (
        <details className="options">
          <summary>Options</summary>
          {more.map(input)}
        </details>
      )}
    </>
  );
}

/**
 * Draft's options, under the bundle. Draft again (`again`) sends force, so it
 * says first what it overwrites, and that unsaved edits here are lost. While
 * the idea has unsaved edits (`ideaDirty`), its button says it saves them first.
 */
function DraftForm({ bundleKey, again, dirty, ideaDirty, onStart, onCancel }) {
  const fields = workFields("draft", { again });
  const [values, setValues] = useState(() => initialValues(fields));
  return (
    <form
      className="inline-form"
      onSubmit={(e) => {
        e.preventDefault();
        onStart(jobOpts("draft", values, { again }));
      }}
    >
      {again && (
        <p className="error">
          Drafting again overwrites this bundle's drafts in .factory/packets/ ({bundleKey}.md and
          any split parts).
          {dirty && " Your unsaved edits here are lost."}
        </p>
      )}
      <OptionFields fields={fields} values={values} setValues={setValues} />
      <div className="buttons">
        <button type="submit" className="primary">
          {draftLabel({ again, ideaDirty })}
        </button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** Revise's comment and its options, under the part it revises. */
function ReviseForm({ dirty, onStart, onCancel }) {
  const fields = workFields("revise");
  const [comment, setComment] = useState("");
  const [values, setValues] = useState(() => initialValues(fields));
  const field = useRef(null);
  useEffect(() => field.current?.focus({ preventScroll: true }), []);
  return (
    <form
      className="inline-form"
      onSubmit={(e) => {
        e.preventDefault();
        onStart({ comment, opts: jobOpts("revise", values) });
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
      <OptionFields fields={fields} values={values} setValues={setValues} />
      <div className="buttons">
        <button type="submit" className="primary" disabled={!comment.trim()}>
          {dirty ? "Save and revise" : "Revise"}
        </button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/**
 * Asks before posting: posting writes to GitHub, where others see it. On a
 * split it offers to post every part without asking.
 */
function PostConfirm({ part, dirty, onPost, onCancel }) {
  const context = { of: part.of };
  const fields = workFields("post", context);
  const [values, setValues] = useState(() => initialValues(fields));
  return (
    <div className="inline-form confirm">
      <p>
        {part.issue
          ? `Write this draft to issue #${part.issue} on GitHub?`
          : "Open a new GitHub issue, labelled factory, from this draft?"}{" "}
        {part.of > 1 && !values.yes && "Post asks again before posting every part of the split. "}
        <span className="muted">Others with access to the repository will see it.</span>
      </p>
      <OptionFields fields={fields} values={values} setValues={setValues} />
      <div className="buttons">
        <button
          type="button"
          className="primary"
          onClick={() => onPost(jobOpts("post", values, context))}
        >
          {dirty ? "Save and post" : "Post"}
        </button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/**
 * Build's options: post, force (after an earlier run), and model,
 * effort, budget and repairs under "Options". An earlier run is the part's `run`, or
 * a worktree or branch the server says a run of `issue` left: a run that
 * stopped before writing its result leaves those but no `run`, and build
 * will not start over them without force.
 */
function BuildForm({ issue, run, dirty, onStart, onCancel }) {
  const [left, setLeft] = useState(false);
  useEffect(() => {
    if (!issue) return;
    let live = true;
    api(`/api/runs/leftovers/${issue}`)
      .then((r) => live && setLeft(r.worktrees.length + r.branches.length > 0))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [issue]);
  const context = { run: Boolean(run) || left };
  const fields = workFields("build", context);
  const [values, setValues] = useState(() => initialValues(workFields("build", { run: true })));
  return (
    <form
      className="inline-form"
      onSubmit={(e) => {
        e.preventDefault();
        onStart(jobOpts("build", values, context));
      }}
    >
      {dirty && (
        <p className="error">
          A build works from issue #{issue} as posted, not from the unsaved edits here.
        </p>
      )}
      <OptionFields
        fields={fields}
        values={values}
        setValues={setValues}
        extra={{ force: values.post ? ", and close its PR" : "" }}
      />
      <div className="buttons">
        <button type="submit" className="primary">
          {values.post ? "Build and open a PR" : "Build locally"}
        </button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/**
 * The name a bundle's drafts have in .factory/packets/: its first draft's key,
 * else its local idea's, else its key (a bundle with an ID is keyed by it).
 */
function draftKeyOf(bundle) {
  const part = bundle.parts.find((p) => p.file);
  if (part) return reviseTarget(part.file, part.part);
  if (bundle.idea?.kind === "local") return bundle.idea.file.replace(/\.md$/, "");
  return bundle.key;
}

/**
 * The bundle's own actions, above its parts. At `idea`: "Draft…" (draft's
 * options: ask, model, effort, budget) on the idea's file or issue number
 * and, for an open issue with no draft here, "Check" and "Build…" on it (an
 * issue written by hand from the Factory task template needs no draft here).
 * With a draft and an idea to draft from (a local idea or an issue): "Draft
 * again…", the same options sent with force, which asks first, saying that it
 * overwrites the bundle's drafts in .factory/packets/ (`<key>.md` and any
 * split parts) and, with unsaved edits open, that they are lost.
 *
 * `dirty` is whether the drafts have unsaved edits, for Draft again's warning;
 * `ideaDirty` whether the idea has, which Draft and Draft again save first with
 * `saveIdea`, starting no job when that fails.
 */
function BundleActions({ bundle, start, dirty, ideaDirty = false, saveIdea }) {
  const [action, setAction] = useState(null);
  const idea = bundle.idea;
  const source =
    idea?.kind === "local" ? idea.path : idea?.kind === "issue" ? String(idea.number) : "";
  const issueIdea = bundle.stage === "idea" && idea?.kind === "issue";
  const canDraft = bundle.stage === "idea" && Boolean(source);
  const canDraftAgain = bundle.parts.some((p) => p.file) && Boolean(source);
  if (!canDraft && !canDraftAgain) return null;
  const toggle = (name) => setAction(action === name ? null : name);
  return (
    <>
      <div className="buttons">
        {canDraft && (
          <button
            type="button"
            className={action === "draft" ? "primary active" : "primary"}
            onClick={() => toggle("draft")}
          >
            Draft…
          </button>
        )}
        {issueIdea && (
          <>
            <button type="button" onClick={() => start({ command: "check", target: source })}>
              Check
            </button>
            <button
              type="button"
              className={action === "build" ? "active" : ""}
              onClick={() => toggle("build")}
            >
              Build…
            </button>
          </>
        )}
        {canDraftAgain && (
          <button
            type="button"
            className={action === "again" ? "active" : ""}
            onClick={() => toggle("again")}
          >
            Draft again…
          </button>
        )}
      </div>
      {(action === "draft" || action === "again") && (
        <DraftForm
          key={action}
          bundleKey={draftKeyOf(bundle)}
          again={action === "again"}
          dirty={dirty}
          ideaDirty={ideaDirty}
          onStart={async (opts) => {
            if (ideaDirty && saveIdea && !(await saveIdea())) return;
            const job = await start({ command: "draft", target: source, opts });
            if (job) setAction(null);
          }}
          onCancel={() => setAction(null)}
        />
      )}
      {action === "build" && (
        <BuildForm
          issue={idea.number}
          run={null}
          dirty={false}
          onStart={(opts) =>
            start({ command: "build", target: source, opts }).then((job) => job && setAction(null))
          }
          onCancel={() => setAction(null)}
        />
      )}
    </>
  );
}

/**
 * Archive (not planned) and Unarchive. Archiving asks first: the bundle
 * leaves the Bundles board, and its issues are closed on GitHub as not
 * planned, its PRs left alone. Unarchiving does not reopen them.
 *
 * Shown for a bundle with an ID, or with an issue as its idea (archiveTargetOf);
 * a bundle with no ID whose idea is a local file cannot be archived. Archive
 * works as `zymase archive` does (POST /api/bundles/archive, by ID, or by
 * issue for an issue bundle with no ID, which mints it a record) and shows any
 * issue it could not close. An archived bundle shows its stage as `archived`
 * with the time; "Unarchive" clears `archived`, giving back the stage its
 * parts give it and its actions, and the view says the issues stay closed.
 */
function ArchiveControls({ bundle, onDone, setError }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [closeErrors, setCloseErrors] = useState("");
  const target = archiveTargetOf(bundle);
  if (!target) return null;

  const send = async (archived) => {
    setBusy(true);
    setCloseErrors("");
    try {
      const { errors } = await archiveBundle(target, archived);
      setAsking(false);
      setCloseErrors(
        errors.map(({ issue, error }) => `could not close #${issue}: ${error}`).join("\n"),
      );
      onDone();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="archive">
      {bundle.archived ? (
        <div className="buttons">
          <button type="button" disabled={busy} onClick={() => send(false)}>
            Unarchive
          </button>
          <span className="muted small">
            Archived {new Date(bundle.archived).toLocaleString()}. Unarchiving does not reopen its
            issues on GitHub.
          </span>
        </div>
      ) : (
        <div className="buttons">
          <button
            type="button"
            className={asking ? "active" : ""}
            onClick={() => setAsking(!asking)}
          >
            Archive (not planned)…
          </button>
        </div>
      )}
      {!bundle.archived && asking && (
        <div className="inline-form confirm">
          <p>
            Archive this bundle as not planned? It leaves the Bundles board, and its issues are
            closed on GitHub as not planned.{" "}
            <span className="muted">Its pull requests are left alone.</span>
          </p>
          <div className="buttons">
            <button type="button" className="primary" disabled={busy} onClick={() => send(true)}>
              Archive
            </button>
            <button type="button" onClick={() => setAsking(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      <ErrorNote message={closeErrors} onDismiss={() => setCloseErrors("")} />
    </div>
  );
}

/**
 * A draft's editor, in a modal over the bundle. Save writes the file and
 * closes; Close (or Esc) keeps unsaved edits, which the part marks "unsaved";
 * Revert drops them.
 */
function EditDialog({ open, title, text, setText, dirty, onSave, onRevert, onClose }) {
  const dialog = useRef(null);
  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={dialog} className="edit-dialog" onClose={onClose}>
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          onSave();
        }}
      >
        <h3>{title}</h3>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          aria-label={`${title} text`}
        />
        <div className="buttons">
          <button type="submit" className="primary" disabled={!dirty}>
            {dirty ? "Save" : "Saved"}
          </button>
          <button type="button" onClick={onRevert} disabled={!dirty}>
            Revert
          </button>
          <button type="button" onClick={onClose}>
            Close
          </button>
        </div>
      </form>
    </dialog>
  );
}

/**
 * One part of an opened bundle: its editor (when it has a draft here) and its
 * actions. Check, Revise and Post act on the file, so they save unsaved edits
 * first. After each job waits or ends (`version`) the draft is read again: an
 * unedited editor takes the new text, and an edited one says the file changed.
 * An archived bundle's part shows its text read-only, with no actions. On the
 * review screen (`review`) it opens at once, labels Check "Check against code",
 * has no Post of its own, and gives the screen its save through `onSaver`, so
 * the screen's Post saves unsaved edits first.
 *
 * Each part is a box, closed at first, that opens from its line (title, part
 * n of m, issue, lint, run with its finished time, and PR); an open part's
 * file path is followed by when the draft was last modified, then its
 * actions, then its draft rendered as Markdown (Markdown.jsx, no raw HTML).
 * "Edit…" opens the text in EditDialog; Close keeps the edits unsaved, marked
 * on the part's line, with a Save beside "Edit…".
 */
function PartPanel({
  part,
  bundle,
  start,
  onDirty,
  onSaved,
  setError,
  version,
  review = false,
  onSaver,
}) {
  const [text, setText] = useState(null);
  const [saved, setSaved] = useState(null);
  const [onDisk, setOnDisk] = useState(null);
  const [action, setAction] = useState(null);
  const [open, setOpen] = useState(review);
  const [editing, setEditing] = useState(false);
  const dirty = text !== null && text !== saved;
  const id = part.file ?? "";
  const latest = useRef({ text, saved });
  latest.current = { text, saved };

  useEffect(() => {
    setDirty(id, dirty);
    onDirty(id, dirty);
  }, [id, dirty, onDirty]);
  useEffect(
    () => () => {
      setDirty(id, false);
      onDirty(id, false);
    },
    [id, onDirty],
  );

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
  const saver = useRef(save);
  saver.current = save;
  useEffect(() => {
    if (!onSaver) return;
    onSaver(id, saver);
    return () => onSaver(id, null);
  }, [id, onSaver]);
  /** Saves, then starts the job; resolves the job, or nothing if either failed. */
  const saveThenStart = async (spec) => {
    if (await save()) return start(spec);
  };
  const loadDisk = () => {
    setText(onDisk);
    setSaved(onDisk);
    setOnDisk(null);
  };
  const target = part.file ? reviseTarget(part.file, part.part) : "";
  const canBuild = (bundle.stage === "posted" || bundle.stage === "built") && part.issue;
  const archived = bundle.stage === "archived";
  const fromIssue = part.file ? imagesFromIssue(part.file) : null;
  const toggle = (name) => setAction(action === name ? null : name);

  const lintProblems = part.lint && (part.lint.missing.length > 0 || part.lint.warnings.length > 0);

  return (
    <details
      className="editor part-panel"
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="part-head">
        <span className="part-title" title={part.path ?? undefined}>
          {part.title || part.file || `#${part.issue ?? ""} (no draft here)`}
        </span>
        {part.of > 1 && <span className="muted">{` · part ${part.part} of ${part.of}`}</span>} ·{" "}
        <Issue part={part} /> <Lint lint={part.lint} /> <RunCell run={part.run} pr={part.pr} />
        {dirty && <span className="badge unsaved">unsaved</span>}
      </summary>
      {part.path && (
        <p className="muted small">
          {part.path}
          {part.modifiedAt != null && ` · modified ${dateTime(part.modifiedAt)}`}
        </p>
      )}
      {lintProblems && (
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
      {!archived && (
        <PartButtons
          part={part}
          target={target}
          dirty={dirty}
          action={action}
          setAction={setAction}
          toggle={toggle}
          canBuild={canBuild}
          save={save}
          saveThenStart={saveThenStart}
          start={start}
          onEdit={() => setEditing(true)}
          review={review}
        />
      )}
      {open && part.file && (
        <Images
          path={imagesPath("packets", part.file)}
          readOnly={archived || fromIssue !== null}
          note={
            fromIssue !== null
              ? `These images come from issue #${fromIssue}; add any there, as uploads are not taken for a draft of an issue.`
              : ""
          }
          version={version}
          onChanged={onSaved}
          setError={setError}
        />
      )}
      {part.file && text !== null && <Markdown text={text} className="draft" />}
      {part.file && text !== null && !archived && (
        <EditDialog
          open={editing}
          title={part.title || part.file}
          text={text}
          setText={setText}
          dirty={dirty}
          onSave={async () => {
            if (await save()) setEditing(false);
          }}
          onRevert={() => setText(saved)}
          onClose={() => setEditing(false)}
        />
      )}
    </details>
  );
}

/**
 * A part's actions: Edit, Save, Check, Revise and Post on its draft, and Build on its issue.
 * "Check" starts a `check` job on the part. "Revise…" opens a comment box
 * under the part with its options and starts a `revise` job on the first
 * part's issue number or key. "Post…" asks first (PostConfirm), saying
 * whether it writes to the part's issue or opens a new one, and on a split
 * offers to post every part without asking (yes). Check, Revise and Post act
 * on the file, so with unsaved edits they save first ("Save and check"). At
 * `posted` and `built`, "Build…" opens BuildForm under the part: post (ticked:
 * push and open the draft PR), force (when an earlier run of the issue left a
 * record, or a worktree or branch `--force` would remove), model, budget and
 * repairs, with the button saying "Build and open a PR" or "Build locally".
 */
function PartButtons({
  part,
  target,
  dirty,
  action,
  setAction,
  toggle,
  canBuild,
  save,
  saveThenStart,
  start,
  onEdit,
  review,
}) {
  const check = review ? "Check against code" : "Check";
  return (
    <>
      <div className="buttons">
        {part.file && (
          <>
            <button type="button" onClick={onEdit}>
              Edit…
            </button>
            {dirty && (
              <button type="button" className="primary" onClick={save}>
                Save
              </button>
            )}
            <button
              type="button"
              onClick={() => saveThenStart({ command: "check", target: part.path })}
            >
              {dirty ? `Save and ${check.toLowerCase()}` : check}
            </button>
            <button
              type="button"
              className={action === "revise" ? "active" : ""}
              onClick={() => toggle("revise")}
            >
              Revise…
            </button>
            {!review && (
              <button
                type="button"
                className={action === "post" ? "active" : ""}
                onClick={() => toggle("post")}
              >
                Post…
              </button>
            )}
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
            saveThenStart({ command: "revise", target, comment, opts }).then(
              (job) => job && setAction(null),
            )
          }
          onCancel={() => setAction(null)}
        />
      )}
      {action === "post" && (
        <PostConfirm
          part={part}
          dirty={dirty}
          onPost={(opts) =>
            saveThenStart({ command: "post", target: part.path, opts }).then(
              (job) => job && setAction(null),
            )
          }
          onCancel={() => setAction(null)}
        />
      )}
      {action === "build" && (
        <BuildForm
          issue={part.issue}
          run={part.run}
          dirty={dirty}
          onStart={(opts) =>
            start({ command: "build", target: String(part.issue), opts }).then(
              (job) => job && setAction(null),
            )
          }
          onCancel={() => setAction(null)}
        />
      )}
    </>
  );
}

/**
 * The "+ New idea" form, a modal dialog over the board: writes a new
 * idea into .factory/ideas/, uploads its images once it is written, and, with
 * "Start drafting right away" ticked, starts its draft with draft's default
 * options through `onStart`. `onAdded` is called once the idea is written (to
 * load the board again), with whether the form is done: it is not when the
 * images were refused, and then the form stays open, says why and starts no
 * draft. A draft that does not start is said through `onDraftError`, as the
 * idea is written. Cmd-Enter or Ctrl-Enter adds; Escape (or the dialog's own
 * cancel) and Cancel cancel (`onCancel`). It is opened with showModal() at
 * once, as StepDialog is, so focus moves into it, to its textarea.
 *
 * It adds the idea as `zymase idea "..."` does (POST /api/ideas); its words
 * are in new-idea.mjs. Images picked (PNG, JPEG, GIF or WebP) go to the
 * idea's `.factory/ideas/<key>.images/`. "Start drafting right away" is off
 * each time the form opens. If the draft does not start, the board says the
 * idea is written but its draft did not start. The new card appears at the
 * top of Ideas (or in Drafting, with its draft); the board stays open and the
 * idea's view does not open.
 */
function NewIdeaDialog({ onStart, onAdded, onDraftError, onCancel }) {
  const dialog = useRef(null);
  const [text, setText] = useState("");
  const [files, setFiles] = useState([]);
  const [draftNow, setDraftNow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const textarea = useRef(null);
  const fileInput = useRef(null);
  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
    textarea.current?.focus();
  }, []);
  const copy = newIdeaCopy(draftNow);
  const blank = !text.trim();
  const add = async (event) => {
    event.preventDefault();
    if (blank || busy) return;
    setBusy(true);
    let idea;
    try {
      idea = await api("/api/ideas", { method: "POST", body: { text } });
    } catch (e) {
      setError(e.message);
      setBusy(false);
      return;
    }
    setText("");
    setFiles([]);
    if (fileInput.current) fileInput.current.value = "";
    try {
      if (files.length) await upload(imagesPath("ideas", idea.file), files);
    } catch (e) {
      setError(`${idea.path} is written, but its images were not added: ${e.message}`);
      setBusy(false);
      onAdded(false);
      return;
    }
    if (draftNow) {
      try {
        await onStart({
          command: "draft",
          target: idea.path,
          opts: jobOpts("draft", initialValues(workFields("draft")), { again: false }),
        });
      } catch (e) {
        onDraftError(`${idea.path} is written, but its draft did not start: ${e.message}`);
      }
    }
    onAdded(true);
  };
  return (
    <dialog ref={dialog} className="new-idea-dialog" onClose={onCancel}>
      <form
        onSubmit={add}
        onKeyDown={(e) => {
          const key = newIdeaKey(e);
          if (key === "add") {
            e.preventDefault();
            if (!blank && !busy) e.currentTarget.requestSubmit();
          } else if (key === "cancel") {
            e.preventDefault();
            onCancel();
          }
        }}
      >
        <label>
          <strong>{NEW_IDEA_PROMPT}</strong>
          <textarea
            ref={textarea}
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={4}
            disabled={busy}
          />
          <span className="muted small">{NEW_IDEA_HINT}</span>
        </label>
        <div className="add-images">
          <label>
            Images{" "}
            <input
              ref={fileInput}
              type="file"
              accept={IMAGE_ACCEPT}
              multiple
              disabled={busy}
              onChange={(e) => setFiles([...e.target.files])}
            />
          </label>
          <p className="muted small">{IMAGE_NOTE}</p>
        </div>
        <label className="check">
          <input
            type="checkbox"
            checked={draftNow}
            disabled={busy}
            onChange={(e) => setDraftNow(e.target.checked)}
          />
          Start drafting right away
        </label>
        <p className="muted small">{copy.note}</p>
        <div className="buttons">
          <button type="submit" className="primary" disabled={blank || busy}>
            {copy.button}
          </button>
          <button type="button" onClick={onCancel}>
            Cancel
          </button>
        </div>
        <ErrorNote message={error} onDismiss={() => setError("")} />
      </form>
    </dialog>
  );
}

const COLLAPSED_KEY = "zymase-board-collapsed";

/** The keys of the board's rows collapsed last in this tab; none at first. */
function savedCollapsed() {
  try {
    const keys = JSON.parse(window.sessionStorage.getItem(COLLAPSED_KEY) ?? "null");
    if (Array.isArray(keys) && keys.every((k) => typeof k === "string")) return keys;
  } catch {
    // not JSON; none
  }
  return [];
}

/**
 * What the Bundles board and a bundle's view are made from: the ideas, drafts,
 * runs, PRs and bundle records, loaded again as jobs wait or end and as the
 * server's copy of GitHub changes. `refresh` asks the server to read GitHub again.
 * Also the job view's, to name a job's bundle and part.
 *
 * The issues and PRs come from the server's copy of the GitHub lists (GET
 * /api/ideas and GET /api/prs), not fetched on each load; the screens listen
 * on GET /api/github/events while open and reload each time the copy changes,
 * and each time a job starts waiting or ends, keeping an open bundle's editors
 * as they are. "Refresh from GitHub" (POST /api/github/refresh) fetches the
 * copy again.
 */
export function useSources(jobsVersion) {
  const [sources, setSources] = useState(null);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    // Without the PRs nothing is merged, so nothing is hidden and the rest still lists.
    const prs = api("/api/prs").catch((e) => ({
      prs: [],
      prsError: `could not list the GitHub pull requests: ${e.message}`,
    }));
    Promise.all([api("/api/ideas"), api("/api/packets"), api("/api/runs"), prs, bundleRecords()])
      .then(([ideas, packets, runs, prList, records]) => {
        setSources({
          ideas,
          packets,
          runs,
          prs: prList.prs,
          prsError: prList.prsError,
          prsSyncError: prList.syncError,
          records,
        });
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

  const refresh = () =>
    refreshGithub()
      .then(load)
      .catch((e) => setError(e.message));

  return { sources, error, setError, load, refresh };
}

/**
 * The Refresh from GitHub button and the load's errors, above both screens,
 * and a notice when the server's copy of GitHub is not kept in sync.
 * The notice is the server's `syncError`: why `gh webhook forward` is not
 * running. A failed `gh` issue or PR list shows its error, and the rest is
 * still listed.
 */
export function SourceErrors({ sources, error, setError }) {
  const syncError = sources?.ideas.syncError ?? sources?.prsSyncError;
  return (
    <>
      <ErrorNote message={error} onDismiss={() => setError("")} />
      <ErrorNote message={sources?.ideas.issuesError} />
      <ErrorNote message={sources?.prsError} />
      {syncError && (
        <p className="sync note" role="status">
          <span>{syncError}</span>
        </p>
      )}
    </>
  );
}

/**
 * The Bundles screen: a board (board.mjs) with a column per stage (Ideas,
 * Drafting, Ready to Review, Ready to Build, Building, Ready to Merge), a top row
 * of the ideas, drafts and one-part bundles, and a row per bundle of two or
 * more parts once one is posted; merged bundles are on the Merged screen
 * instead, linked from the header. Clicking a card opens it in a side panel;
 * dragging an idea to Drafting or a posted part from Ready to Build to
 * Building, within its own
 * row, opens that step's confirm dialog (any other drop snaps back);
 * jobs start through `onStart`. "+ New idea" opens its form in a modal over
 * the board; the idea it adds shows on the board, which stays open.
 * A waiting job's "Answer n questions" (on its card or in the side panel),
 * and the header's "n waiting on you" (the job that has waited longest),
 * open the answer drawer over the board; `onJobsChanged` refreshes the job
 * list once it has answered or stopped a job.
 *
 * The header has "Bundles", "n waiting on you" (when any job waits),
 * "+ New idea", "Refresh from GitHub", and links to the Merged and Archived
 * screens. Archived bundles are not on the board; their view and a job's
 * "Open its bundle" still open them.
 *
 * The board always has the side panel on its right, so its width does not
 * change as cards are selected. Clicking the selected card again, or the
 * panel's Close, clears the selection and brings back the prompt.
 */
export function Work({ jobsVersion, jobs, onStart, onJobsChanged }) {
  const { sources, error, setError, load, refresh } = useSources(jobsVersion);
  // Whether the "+ New idea" form is open, and why a new idea's draft did not start.
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState("");
  const [collapsed, setCollapsed] = useState(savedCollapsed);
  useEffect(() => {
    window.sessionStorage.setItem(COLLAPSED_KEY, JSON.stringify(collapsed));
  }, [collapsed]);
  const [selected, setSelected] = useState(null);
  // The key of the card being dragged, and of the card dropped whose step's dialog is open.
  const [dragged, setDragged] = useState(null);
  const [dropped, setDropped] = useState(null);
  // The id of the job whose questions the answer drawer shows.
  const [answering, setAnswering] = useState(null);

  const all = sources ? bundles(sources) : [];
  const open = Object.keys(sources?.ideas.issueTimes ?? {}).map(Number);
  const { top, rows } = board(all, jobs ?? [], open);
  const waiting = waitingCount(jobs ?? []);
  const cards = [top, ...rows.map((r) => r.cells)].flatMap((cells) =>
    COLUMNS.flatMap((c) => cells[c].cards),
  );
  const card = cards.find((c) => c.key === selected) ?? null;
  const droppedCard = cards.find((c) => c.key === dropped) ?? null;
  const drag = { dragged, onDrag: setDragged, onDrop: setDropped };
  const toggleRow = (key) =>
    setCollapsed(
      collapsed.includes(key) ? collapsed.filter((k) => k !== key) : [...collapsed, key],
    );
  const select = (key) => setSelected(selected === key ? null : key);
  const topCount = COLUMNS.reduce((n, c) => n + top[c].cards.length, 0);
  const longest = firstWaiting(jobs ?? []);
  const answerJob = (jobs ?? []).find((j) => j.id === answering);
  const answerCard = cards.find((c) => c.jobs.some((j) => j.id === answering)) ?? null;
  // A draft or revise of a bundle's row is on none of its cards: its bundle stands in.
  const answerBundle = answerCard?.bundle ?? (answerJob ? findBundle(all, answerJob.ref) : null);
  const answerPlace = answerCard ?? (answerBundle ? { bundle: answerBundle, part: null } : null);

  return (
    <section className="board-screen">
      <div className="heading">
        <h2>
          Bundles
          {waiting > 0 && longest && (
            <button
              type="button"
              className="waiting-tag"
              title="Answer the job that has waited longest"
              onClick={() => setAnswering(longest.id)}
            >
              {waiting} waiting on you
            </button>
          )}
        </h2>
        <div className="buttons">
          <button
            type="button"
            className="primary"
            disabled={adding}
            onClick={() => {
              setAddError("");
              setAdding(true);
            }}
          >
            + New idea
          </button>
          <button type="button" onClick={refresh}>
            Refresh from GitHub
          </button>
          <a className="button" href={routeHash({ screen: "merged" })}>
            Merged
          </a>
          <a className="button" href={routeHash({ screen: "archived" })}>
            Archived
          </a>
        </div>
      </div>
      <SourceErrors sources={sources} error={error} setError={setError} />
      <ErrorNote message={addError} onDismiss={() => setAddError("")} />
      {!sources && !error && <p className="muted">Loading…</p>}
      {sources && !topCount && !rows.length && <p className="muted">No ideas, drafts or runs.</p>}
      <div className="board-layout">
        <div className="board">
          <div className="board-row board-columns">
            {COLUMNS.map((c) => (
              <div key={c} className="board-column-title">
                {COLUMN_TITLES[c]}
              </div>
            ))}
          </div>
          {topCount > 0 && (
            <BoardCells
              cells={top}
              selected={selected}
              onSelect={select}
              onAnswer={setAnswering}
              {...drag}
            />
          )}
          {rows.map((row) => {
            const shut = collapsed.includes(row.key);
            return (
              <div key={row.key} className={`board-lane ${row.waiting ? "waiting" : ""}`}>
                {/* A row's header: a toggle that collapses the row (rows start expanded;
                    which are collapsed is kept for the tab), the bundle's title, "n parts ·
                    n merged · $cost" (rowSummary: its parts' latest build runs' costs;
                    earlier runs and draft and revise jobs are not counted), "waiting on
                    you" while any of its bundle's jobs waits, and Open, its view. */}
                <div className="board-lane-head">
                  <button
                    type="button"
                    className="link"
                    aria-expanded={!shut}
                    onClick={() => toggleRow(row.key)}
                  >
                    {shut ? "▸" : "▾"}
                  </button>
                  <strong>{bundleTitle(row.bundle)}</strong>
                  <span className="muted small">
                    {row.parts} parts · {row.merged} merged · ${row.cost.toFixed(2)}
                  </span>
                  {row.waiting && <span className="waiting-tag">waiting on you</span>}
                  <a className="small" href={routeHash({ screen: "bundle", key: row.key })}>
                    Open
                  </a>
                </div>
                {!shut && (
                  <BoardCells
                    cells={row.cells}
                    selected={selected}
                    onSelect={select}
                    onAnswer={setAnswering}
                    {...drag}
                  />
                )}
              </div>
            );
          })}
        </div>
        {card ? (
          <CardPanel
            key={card.key}
            card={card}
            cards={cards}
            jobs={jobs ?? []}
            onStart={onStart}
            onAnswer={setAnswering}
            onClose={() => setSelected(null)}
          />
        ) : (
          <EmptyPanel />
        )}
      </div>
      {droppedCard && (
        <StepDialog
          key={`step:${droppedCard.key}`}
          card={droppedCard}
          cards={cards}
          jobs={jobs ?? []}
          onStart={onStart}
          onClose={() => setDropped(null)}
        />
      )}
      {adding && (
        <NewIdeaDialog
          onStart={onStart}
          onAdded={(done) => {
            if (done) setAdding(false);
            load();
          }}
          onDraftError={setAddError}
          onCancel={() => setAdding(false)}
        />
      )}
      {answering && (
        <AnswerDrawer
          key={`answer:${answering}`}
          id={answering}
          job={answerJob}
          title={answerJob ? drawerTitle(answerJob, answerPlace) : "Answer"}
          card={answerPlace}
          place={answerCard ? cardPlace(answerCard) : null}
          onClose={() => setAnswering(null)}
          onChanged={onJobsChanged}
        />
      )}
    </section>
  );
}

/**
 * One row of the board: a cell per column, each with its cards. A cell is a
 * drop target only for the card being dragged
 * (`dragged`) when it is in this row and dropStep allows the move; any other
 * drop is refused and the browser snaps the card back. A drop calls `onDrop`
 * with the card's key and moves nothing: the card's column follows from the
 * board's data.
 *
 * While a card is dragged only the cell it may be dropped on is highlighted.
 * The drop opens the same confirm dialog as the side panel's button: "Cancel,
 * put it back" leaves the card where it was, and once the job starts the card
 * moves with the board's next reload. A blocked part dropped on Building gets
 * the dialog's refusal and stays in Ready to Build, with "Build #n instead"
 * on offer. A drag never builds a whole bundle, only the dropped part's
 * issue. Dragging is by mouse only; the side panel's button is the keyboard
 * path.
 */
function BoardCells({ cells, selected, onSelect, onAnswer, dragged, onDrag, onDrop }) {
  const [over, setOver] = useState(null);
  const moving =
    dragged == null
      ? null
      : (COLUMNS.flatMap((c) => cells[c].cards).find((card) => card.key === dragged) ?? null);
  const allowed = (c) => moving != null && dropStep(moving, c) != null;
  return (
    <div className="board-row">
      {COLUMNS.map((c) => (
        <section
          key={c}
          aria-label={COLUMN_TITLES[c]}
          className={`board-cell ${over === c && allowed(c) ? "drop-target" : ""}`}
          onDragOver={(e) => {
            if (!allowed(c)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            setOver(c);
          }}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) setOver((o) => (o === c ? null : o));
          }}
          onDrop={(e) => {
            setOver(null);
            if (!allowed(c)) return;
            e.preventDefault();
            onDrag(null);
            onDrop(moving.key);
          }}
        >
          {cells[c].cards.map((card) => (
            <BoardCard
              key={card.key}
              card={card}
              selected={selected === card.key}
              onSelect={() => onSelect(card.key)}
              onAnswer={onAnswer}
              onDrag={onDrag}
            />
          ))}
        </section>
      ))}
    </div>
  );
}

/** A card's title: its part's draft title, else its bundle's. */
const cardTitle = (card) =>
  (card.part && card.bundle.parts.length > 1 ? card.part.title || card.part.file : null) ??
  bundleTitle(card.bundle);

/** "blocked by #1, #2". */
const blockedText = (card) => `blocked by ${card.blockedBy.map((n) => `#${n}`).join(", ")}`;

/**
 * A card: its title, "· n parts" for a split with nothing posted, and #n once
 * posted; amber while a job waits, dashed and
 * grey while blocked. Draggable: `onDrag` gets its key when a drag starts and
 * null when it ends. A card with a waiting job has "Answer n questions" beside
 * it (not inside: the card is a button), which calls `onAnswer` with the job's id.
 */
function BoardCard({ card, selected, onSelect, onAnswer, onDrag }) {
  const waiting = card.jobs.find((j) => j.state === "waiting");
  const parts = splitParts(card);
  const classes = [
    "card",
    card.waiting && "waiting",
    card.blockedBy.length > 0 && "blocked",
    selected && "selected",
  ].filter(Boolean);
  const button = (
    <button
      type="button"
      className={classes.join(" ")}
      aria-pressed={selected}
      onClick={onSelect}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData("text/plain", card.key);
        e.dataTransfer.effectAllowed = "move";
        onDrag(card.key);
      }}
      onDragEnd={() => onDrag(null)}
    >
      <span className="card-title">{cardTitle(card)}</span>
      {parts != null && <span className="muted small"> · {parts} parts</span>}
      {card.part?.issue != null && <span className="muted small"> #{card.part.issue}</span>}
      {card.blockedBy.length > 0 && <span className="small blocked-note">{blockedText(card)}</span>}
    </button>
  );
  if (!waiting) return button;
  return (
    <div className="card-wrap">
      {button}
      <button type="button" className="card-answer small" onClick={() => onAnswer(waiting.id)}>
        {answerLabel(waiting)}
      </button>
    </div>
  );
}

/**
 * What a card is doing: its running or waiting job, else its latest run's
 * state and reasons with its PR, else its PR, else nothing.
 */
function CardStatus({ card }) {
  const live = card.jobs.find((j) => j.state !== "done");
  if (live)
    return (
      <p>
        <a href={routeHash({ screen: "job", id: live.id })}>
          {live.command} {live.state === "waiting" ? "is waiting for you" : "is running"}
        </a>
      </p>
    );
  const part = card.part;
  if (part?.run || part?.pr)
    return (
      <p>
        <RunCell run={part.run} pr={part.pr} />
      </p>
    );
  return <p className="muted">Nothing is running.</p>;
}

/** A step button's label, by command. */
const STEP_LABELS = { draft: "Draft…", post: "Post…", build: "Build…" };

/**
 * Whether an earlier run of `issue` left a worktree or branch, which build
 * will not start over without force. False until the server says, and with
 * no issue.
 */
function useLeftovers(issue) {
  const [left, setLeft] = useState(false);
  useEffect(() => {
    if (!issue) return;
    let live = true;
    api(`/api/runs/leftovers/${issue}`)
      .then((r) => live && setLeft(r.worktrees.length + r.branches.length > 0))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [issue]);
  return left;
}

/** "about 4m and $1.20, the median of the last 3 build runs", or the fallback. */
function estimateText(command, estimate) {
  if (!estimate) return `No earlier ${command} runs to go by.`;
  const runs =
    estimate.runs === 1 ? `the last ${command} run` : `the last ${estimate.runs} ${command} runs`;
  return `About ${estimate.time} and $${estimate.cost.toFixed(2)}, the median of ${runs}.`;
}

/**
 * One step's plan (board.mjs's stepPlan) in the confirm dialog: what it will
 * do, its estimate and its options, with Start and "Cancel, put it back". A
 * refused build says why and offers "Build #n instead" in place of Start.
 */
function StepBody({ plan, onStart, onCancel, onInstead }) {
  const { command, part, refusal } = plan;
  const left = useLeftovers(command === "build" && !refusal ? plan.target : null);
  const context =
    command === "build"
      ? { run: Boolean(part?.run) || left }
      : command === "post"
        ? { of: plan.parts ? 1 : (part?.of ?? 1) }
        : { again: false };
  const fields = workFields(command, context);
  // Build's values include force from the start, for when leftovers show it.
  const [values, setValues] = useState(() =>
    initialValues(command === "build" ? workFields("build", { run: true }) : fields),
  );
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const title =
    command === "draft"
      ? `Draft ${plan.target}`
      : command === "post"
        ? `Post ${part?.file ?? plan.target}`
        : `Build #${plan.target}`;
  const submit = async (e) => {
    e.preventDefault();
    if (refusal) {
      onInstead(refusal.issue);
      return;
    }
    setBusy(true);
    setError("");
    try {
      const opts = jobOpts(command, values, context);
      // One part of a split: --parts names it, and yes skips post's own question.
      await onStart({
        command,
        target: plan.target,
        opts: plan.parts ? { ...opts, yes: true, parts: plan.parts } : opts,
      });
      onCancel();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  return (
    <form method="dialog" className="inline-form" onSubmit={submit}>
      <h3>{title}</h3>
      {refusal ? (
        <p className="error" role="alert">
          Issue #{plan.target} is {refusal.text}.
        </p>
      ) : (
        <>
          <ul className="step-does">
            {plan.does.map((d) => (
              <li key={d}>{d}</li>
            ))}
          </ul>
          {command === "post" && !plan.parts && (part?.of ?? 1) > 1 && !values.yes && (
            <p className="muted">Post asks again before posting every part of the split.</p>
          )}
          <p className="muted">
            {estimateText(command, plan.estimate)}
            {"budget" in values && ` Up to $${values.budget}.`}
          </p>
          <OptionFields
            fields={fields}
            values={values}
            setValues={setValues}
            extra={command === "build" ? { force: values.post ? ", and close its PR" : "" } : {}}
          />
        </>
      )}
      <ErrorNote message={error} onDismiss={() => setError("")} />
      <div className="buttons">
        <button type="submit" className="primary" disabled={busy}>
          {refusal ? refusal.offer : "Start"}
        </button>
        <button type="button" onClick={onCancel}>
          Cancel, put it back
        </button>
      </div>
    </form>
  );
}

/**
 * The confirm dialog for a card's next step (Draft, Post or Build), a modal
 * opened at once: focus moves into it, and Escape or "Cancel, put it back"
 * closes it as Cancel. Start starts the job and closes it; a failed start
 * shows its error and keeps it open. A build blocked by an open issue is
 * refused, with "Build #n instead", which shows the build of #n: through its
 * card among `cards` when one is on the board, so it is refused in turn when
 * it is blocked too. Built from the card and the job list alone, so it can
 * open from anywhere a card is.
 *
 * It says what the step will do (stepPlan's `does`: draft reads the idea and
 * the repository, writes a task packet or a split to .factory/packets/ and may
 * ask questions; post writes the draft to its issue or opens a new issue
 * labelled factory, which others with access see; build works in a separate
 * worktree, runs the checks and opens a draft PR, or comments on the issue
 * when post is off) and roughly how long it takes and what it costs
 * (stepEstimate: the median time and cost of the 10 most recent jobs of the
 * command in the job list that ended well, with how many that is, or "No
 * earlier <command> runs to go by"), adding "Up to $<budget>" where the step
 * has a budget. It offers the step's options as the bundle view's forms do
 * (post's "post every part" on a part of a split; build's force only after an
 * earlier run or when one left a worktree or branch). The refusal reads
 * "blocked by #n, which isn't merged yet, so build would stop without doing
 * anything", naming the first open issue its Blocked by names. When it closes
 * from the side panel, focus returns to the step button.
 */
function StepDialog({ card, jobs, cards = [], onStart, onClose }) {
  const dialog = useRef(null);
  // The blocker the user chose to build instead, if any.
  const [instead, setInstead] = useState(null);
  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
  }, []);
  const plan = instead == null ? stepPlan(card, jobs) : blockerPlan(instead, cards, jobs);
  const close = () => dialog.current?.close();
  return (
    <dialog ref={dialog} className="step-dialog" onClose={onClose}>
      {plan ? (
        <StepBody
          key={`${plan.command}:${plan.target}`}
          plan={plan}
          onStart={onStart}
          onCancel={close}
          onInstead={setInstead}
        />
      ) : (
        <form method="dialog" className="inline-form">
          <p>This card has no step to take now.</p>
          <div className="buttons">
            <button type="submit">Close</button>
          </div>
        </form>
      )}
    </dialog>
  );
}

/** The side panel with no card selected: only a prompt to select one. */
function EmptyPanel() {
  return (
    <aside className="card-panel">
      <p className="muted">Select a card to see its summary.</p>
    </aside>
  );
}

/**
 * The side panel for the selected card: where it is, what is happening, its
 * next step as a button opening the step's confirm dialog (or "Answer n
 * questions", opening the answer drawer on the waiting job), and its jobs. A blocked part's button stays enabled, so
 * its dialog's refusal can be reached. Its Close clears the selection, bringing
 * back the empty panel's prompt.
 *
 * Where it is comes from cardPlace ("idea", "draft", "draft · 2 parts",
 * "part 3 of 4 · posted as #90"); what is happening from CardStatus; the
 * next step from nextAction ("Draft…" on an idea, "Post…" on a draft in Ready
 * to Review, "Build…" on a part in Ready to Build, one whose run ended with no
 * merged PR, or one in Ready to Merge as a rebuild; none while its build
 * runs). A card in Drafting has no step button but "Answer n questions"
 * while its draft or revise waits: an idea being drafted shows "idea ·
 * drafting", a draft drafted again or revised "draft". Its status link ("… is
 * waiting for you") and its job list open the job screen. A blocked part's
 * panel says "blocked by #n (still open)". The bundle's title links to its
 * view.
 */
function CardPanel({ card, cards, jobs, onStart, onAnswer, onClose }) {
  const [open, setOpen] = useState(false);
  const button = useRef(null);
  const next = nextAction(card);
  const { bundle } = card;
  const plan = stepPlan(card, jobs);
  // A finished split with nothing posted is reviewed in its bundle's view, not posted from here.
  const review = plan?.command === "post" && reviewing(bundle);
  const label = plan && !review ? STEP_LABELS[plan.command] : null;
  const shut = () => {
    setOpen(false);
    button.current?.focus();
  };
  return (
    <aside className="card-panel">
      <div className="heading">
        <h3>{cardTitle(card)}</h3>
        <button type="button" className="link small" onClick={onClose}>
          Close
        </button>
      </div>
      <p className="muted">
        {cardPlace(card)} ·{" "}
        <a href={routeHash({ screen: "bundle", key: bundle.key })}>{bundleTitle(bundle)}</a>
      </p>
      {card.blockedBy.length > 0 && (
        <p className="blocked-note">{blockedText(card)} (still open)</p>
      )}
      <CardStatus card={card} />
      {next?.action === "answer" && (
        <div className="buttons">
          <button type="button" className="primary" onClick={() => onAnswer(next.job.id)}>
            {answerLabel(next.job)}
          </button>
        </div>
      )}
      {review && (
        <div className="buttons">
          <a className="button primary" href={routeHash({ screen: "bundle", key: bundle.key })}>
            Review…
          </a>
        </div>
      )}
      {label && (
        <div className="buttons">
          <button
            type="button"
            ref={button}
            className={open ? "primary active" : "primary"}
            aria-haspopup="dialog"
            onClick={() => setOpen(true)}
          >
            {label}
          </button>
        </div>
      )}
      {open && (
        <StepDialog card={card} cards={cards} jobs={jobs} onStart={onStart} onClose={shut} />
      )}
      <h4>Jobs</h4>
      {card.jobs.length ? (
        <ul className="card-jobs">
          {card.jobs.map((job) => (
            <li key={job.id}>
              <a href={routeHash({ screen: "job", id: job.id })}>
                {job.command} {job.target.split("/").pop()}
              </a>{" "}
              <span className="muted small">{job.state}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted small">None.</p>
      )}
    </aside>
  );
}

/**
 * The review screen of a finished split with nothing posted (review.mjs's
 * `reviewing`): the parts on the left, each with a checkbox (ticked at first)
 * and a note on its size, and the chosen part's draft on the right. "Post n
 * issues" saves unsaved edits, posts the ticked parts in one job and goes to
 * the board; "Keep as draft" goes to the board without posting. Unticked
 * parts stay drafts, posted later from their own cards in the bundle's row.
 */
function Review({ bundle, start, onDirty, onSaved, setError, version }) {
  const parts = bundle.parts;
  const [ticked, setTicked] = useState(() => new Set(parts.map((p) => p.part)));
  const [selected, setSelected] = useState(parts[0]?.part ?? 1);
  const [busy, setBusy] = useState(false);
  const savers = useRef(new Map());
  const onSaver = useCallback((id, saver) => {
    if (saver) savers.current.set(id, saver);
    else savers.current.delete(id);
  }, []);
  const chosen = parts.filter((p) => ticked.has(p.part)).length;
  const warnings = blockedWarnings(parts, ticked);
  const summary = draftSummary(bundle);
  const board = routeHash({ screen: "bundles" });
  const toggle = (n) =>
    setTicked((prev) => {
      const next = new Set(prev);
      if (next.has(n)) next.delete(n);
      else next.add(n);
      return next;
    });
  const post = async () => {
    setBusy(true);
    for (const saver of savers.current.values()) {
      if (!(await saver.current())) {
        setBusy(false);
        return;
      }
    }
    const job = await start(postSpec(bundle, ticked));
    setBusy(false);
    if (job) window.location.hash = board;
  };
  return (
    <div className="review">
      <h3>
        {bundleTitle(bundle)}
        <span className="muted">
          {" "}
          · Draft ready · {parts.length} parts{summary && ` · ${summary}`}
        </span>
      </h3>
      <p className="muted">
        Nothing is on GitHub yet. Each part you post becomes an issue, and a card of its own in
        Posted.
      </p>
      <div className="review-body">
        <ul className="review-parts">
          {parts.map((part) => (
            <li key={part.part} className={part.part === selected ? "selected" : ""}>
              <input
                type="checkbox"
                checked={ticked.has(part.part)}
                aria-label={`Post part ${part.part}`}
                onChange={() => toggle(part.part)}
              />
              <button type="button" className="link" onClick={() => setSelected(part.part)}>
                <span className="review-part-title">
                  {part.part}. {part.title || part.file}
                </span>
                <span className="muted small">{partNote(part)}</span>
              </button>
            </li>
          ))}
        </ul>
        <div className="review-draft">
          {parts.map((part) => (
            <div key={part.file ?? part.part} hidden={part.part !== selected}>
              <PartPanel
                part={part}
                bundle={bundle}
                start={start}
                onDirty={onDirty}
                onSaved={onSaved}
                setError={setError}
                version={version}
                review
                onSaver={onSaver}
              />
            </div>
          ))}
        </div>
      </div>
      <div className="review-foot">
        {warnings.map((w) => (
          <p key={w} className="blocked-note">
            ! {w}
          </p>
        ))}
        <div className="buttons">
          <button type="button" className="primary" disabled={chosen === 0 || busy} onClick={post}>
            Post {chosen} issue{chosen === 1 ? "" : "s"}
          </button>
          <a className="button" href={board}>
            Keep as draft
          </a>
        </div>
        <p className="muted small">
          Posted issues are visible to anyone who can see the repository.
        </p>
      </div>
    </div>
  );
}

/**
 * The editor of a bundle's local idea (`idea`, or null for none): its text,
 * whether it has unsaved edits, and `save`, which writes them with
 * PUT /api/ideas/:file and then calls `onSaved`, and resolves whether the file
 * holds the editor's text. An unedited editor takes the idea's text each time
 * it is read again; an edited one keeps its edits. It is registered with
 * setDirty as `idea:<file>`, so leaving the screen or the page asks first.
 *
 * Save keeps the idea's file name, even when its first line changes, so its
 * draft and bundle stay linked, and its bundle line; the view then reloads
 * with the new title and text. Saving an idea starts no draft.
 */
function useIdeaEditor(idea, setError, onSaved) {
  const file = idea?.kind === "local" ? idea.file : null;
  const fromDisk = idea?.kind === "local" ? idea.text : null;
  const [text, setText] = useState(fromDisk);
  const [saved, setSaved] = useState(fromDisk);
  const [editing, setEditing] = useState(false);
  const dirty = text !== null && text !== saved;
  const latest = useRef({ text, saved });
  latest.current = { text, saved };
  const shown = useRef(file);

  useEffect(() => {
    const { text: current, saved: last } = latest.current;
    const other = shown.current !== file;
    shown.current = file;
    if (other || current === null || current === last) {
      setText(fromDisk);
      setSaved(fromDisk);
    }
  }, [file, fromDisk]);

  const id = file ? `idea:${file}` : "";
  useEffect(() => {
    if (!id) return;
    setDirty(id, dirty);
    return () => setDirty(id, false);
  }, [id, dirty]);

  const save = async () => {
    if (!dirty || !file) return true;
    try {
      const written = await api(`/api/ideas/${encodeURIComponent(file)}`, {
        method: "PUT",
        body: { text },
      });
      setText(written.text);
      setSaved(written.text);
      onSaved();
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    }
  };
  return { text, setText, saved, dirty, save, editing, setEditing };
}

/**
 * One bundle's view, at `#/bundle/<key>`: its idea, its actions and each of
 * its parts, with nothing of the list. `bundleKey` is a bundle's ID or key, a
 * draft file or an issue number (a job's ref); it opens whatever its stage.
 * `onTitle` is called with the bundle's title once it is loaded (the key if
 * no bundle has it), for the page title.
 *
 * It shows the idea's title and stage, a link back to Bundles, "Refresh from
 * GitHub", `created <date time>` and `updated <date time>` (each left out when
 * not known; a bundle's created time is its record's `created`, else the
 * oldest of its times), its bundle ID, the idea's text (or its issue's title
 * and link) and each part (PartPanel). A local idea's text has "Edit…", with
 * the same dialog as a draft's; Close keeps the edits unsaved, with an
 * "unsaved" badge and a Save beside "Edit…". An archived bundle's idea is
 * read-only, with no "Edit…", it offers none of its actions (no Draft, Draft
 * again, Check, Revise, Post or Build), its drafts and images are read-only,
 * and its stage shows as `archived` with the time (ArchiveControls).
 *
 * Starting a job from any of its forms leaves you where you are, even a draft
 * or revise that may ask a question: the form closes (it stays open, with the
 * error, if the job could not start), and the job appears in the Jobs list as
 * soon as the server accepts it, marked when it waits for you.
 */
export function BundleView({ bundleKey, onStart, onTitle, jobsVersion }) {
  const { sources, error, setError, load, refresh } = useSources(jobsVersion);
  // The bundle's parts with unsaved edits, for Draft again's warning.
  const [dirtyParts, setDirtyParts] = useState(() => new Set());
  const markDirty = useCallback(
    (id, isDirty) =>
      setDirtyParts((prev) => {
        if (prev.has(id) === isDirty) return prev;
        const next = new Set(prev);
        if (isDirty) next.add(id);
        else next.delete(id);
        return next;
      }),
    [],
  );

  const start = (spec) => onStart(spec).catch((e) => setError(e.message));
  const current = sources ? findBundle(bundles(sources), bundleKey) : undefined;
  const title = current ? bundleTitle(current) : bundleKey;
  const ideaEditor = useIdeaEditor(current?.idea ?? null, setError, load);
  useEffect(() => {
    if (sources) onTitle?.(title);
  }, [sources, title, onTitle]);
  const back = (
    <a className="small" href={routeHash({ screen: "bundles" })}>
      ← Bundles
    </a>
  );

  return (
    <section className="bundle-view">
      <p>{back}</p>
      <div className="heading">
        <h2>
          {current ? bundleTitle(current) : bundleKey}
          {current && <span className="muted"> · {current.stage}</span>}
        </h2>
        <button type="button" onClick={refresh}>
          Refresh from GitHub
        </button>
      </div>
      <SourceErrors sources={sources} error={error} setError={setError} />
      {!sources && !error && <p className="muted">Loading…</p>}
      {sources && !current && (
        <p className="muted">
          No bundle is named {bundleKey}. {back}
        </p>
      )}
      {current && (current.created != null || current.updated != null) && (
        <p className="muted small bundle-times">
          {[
            current.created != null && `created ${dateTime(current.created)}`,
            current.updated != null && `updated ${dateTime(current.updated)}`,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      )}
      {current && (
        <div className="work-item">
          {current.id && (
            <p className="muted">
              bundle <code>{current.id}</code>
            </p>
          )}
          {current.idea?.kind === "local" && (
            <>
              <p className="muted">{current.idea.path}</p>
              {current.stage === "archived" ? (
                <pre className="prose">{current.idea.text}</pre>
              ) : (
                <>
                  <pre className="prose">{ideaEditor.text ?? current.idea.text}</pre>
                  <div className="buttons">
                    <button type="button" onClick={() => ideaEditor.setEditing(true)}>
                      Edit…
                    </button>
                    {ideaEditor.dirty && (
                      <>
                        <span className="badge unsaved">unsaved</span>
                        <button type="button" className="primary" onClick={ideaEditor.save}>
                          Save
                        </button>
                      </>
                    )}
                  </div>
                  <EditDialog
                    open={ideaEditor.editing}
                    title={`Idea: ${current.idea.title || current.idea.file}`}
                    text={ideaEditor.text ?? ""}
                    setText={ideaEditor.setText}
                    dirty={ideaEditor.dirty}
                    onSave={async () => {
                      if (await ideaEditor.save()) ideaEditor.setEditing(false);
                    }}
                    onRevert={() => ideaEditor.setText(ideaEditor.saved)}
                    onClose={() => ideaEditor.setEditing(false)}
                  />
                </>
              )}
              <Images
                path={imagesPath("ideas", current.idea.file)}
                readOnly={current.stage === "archived"}
                version={jobsVersion}
                onChanged={load}
                setError={setError}
              />
            </>
          )}
          {current.idea?.kind === "issue" && (
            <p>
              <IdeaCell idea={current.idea} />
            </p>
          )}
          <ArchiveControls bundle={current} onDone={load} setError={setError} />
          {current.stage !== "archived" && (
            <BundleActions
              key={`actions:${current.key}`}
              bundle={current}
              start={start}
              dirty={dirtyParts.size > 0}
              ideaDirty={ideaEditor.dirty}
              saveIdea={ideaEditor.save}
            />
          )}
          {reviewing(current) ? (
            <Review
              key={`review:${current.key}`}
              bundle={current}
              start={start}
              onDirty={markDirty}
              onSaved={load}
              setError={setError}
              version={jobsVersion}
            />
          ) : (
            current.parts.map((part) => (
              <PartPanel
                key={part.file ?? part.run?.dir}
                part={part}
                bundle={current}
                start={start}
                onDirty={markDirty}
                onSaved={load}
                setError={setError}
                version={jobsVersion}
              />
            ))
          )}
        </div>
      )}
    </section>
  );
}
