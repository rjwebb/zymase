import { useCallback, useEffect, useRef, useState } from "react";
import { AnswerDrawer } from "./AnswerDrawer.jsx";
import { answerLabel, drawerTitle, firstWaiting } from "./answer.mjs";
import {
  api,
  approveBuild,
  archiveBundle,
  buildQueue,
  bundleRecords,
  imagesPath,
  imageUrl,
  refreshGithub,
  unqueueBuild,
  upload,
  watchGithub,
} from "./api.mjs";
import {
  blockerPlan,
  board,
  buildLabel,
  bundleTitle,
  COLUMN_TITLES,
  COLUMNS,
  cardPlace,
  cardTitle,
  draftBlockers,
  draftSource,
  dropStep,
  jobPillText,
  liveJobs,
  matchesCard,
  stepButton,
  stepEffects,
  stepPlan,
  waitingCount,
} from "./board.mjs";
import {
  bundleJobs,
  bundleStatus,
  bundleSummary,
  isDrafting,
  isPosting,
  partJobs,
  partStep,
  partWaitsOn,
  shortId,
  stageCounts,
} from "./bundle-view.mjs";
import { setDirty } from "./dirty.mjs";
import { ErrorNote } from "./ErrorNote.jsx";
import { Icon } from "./Icon.jsx";
import { Markdown } from "./Markdown.jsx";
import { NEW_IDEA_HINT, NEW_IDEA_PROMPT, newIdeaCopy, newIdeaKey } from "./new-idea.mjs";
import { initialValues, jobOpts, shownFields, withValue, workFields } from "./options.mjs";
import { routeHash } from "./route.mjs";
import { reviseTarget } from "./targets.mjs";
import { createdUpdated, dateTime } from "./time.mjs";
import { archiveTargetOf, bundles, draftLabel, findBundle, imagesFromIssue } from "./work.mjs";

/**
 * The image types an upload takes (PNG, JPEG, GIF or WebP), as the server
 * checks them; it also takes at most 10 MB each and 10 per idea or draft.
 */
const IMAGE_ACCEPT = "image/png,image/jpeg,image/gif,image/webp";

/**
 * What an uploaded image is for, said beside every upload input: references
 * for draft and revise only (draft copies an idea's images beside its draft,
 * and draft and revise show a draft's images to their session). They are not
 * uploaded to GitHub, so they reach neither the posted issue nor the build
 * session.
 */
const IMAGE_NOTE =
  "Images are references for drafting and revising only; they are not uploaded to GitHub.";

/**
 * An idea's or a draft's images (`path`: its images route) as thumbnails,
 * each opening at full size. Unless `readOnly`, each has Remove, and a small
 * "+ Add image" link uploads more, with IMAGE_NOTE as its tooltip; `note` is
 * said instead when read-only. `version` reads the list again; `onChanged` is called after
 * an upload or a removal. Errors go to `setError`: a refused file adds none of
 * the files picked with it. Shown under a local idea's text and in the
 * bundle's packet when it has a draft. Read-only for an
 * archived bundle, and for a draft of a GitHub issue (imagesFromIssue).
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
          <label className="add-image" title={IMAGE_NOTE}>
            + Add image
            <input
              type="file"
              className="add-image-input"
              accept={IMAGE_ACCEPT}
              multiple
              disabled={busy}
              onChange={add}
            />
          </label>
        </div>
      )}
    </div>
  );
}

/**
 * A draft's lint result: the empty sections by name, the warnings in a list
 * that opens, or "lint ok".
 */
function Lint({ lint }) {
  if (!lint) return null;
  const { missing, warnings } = lint;
  if (!missing.length && !warnings.length)
    return (
      <span className="state PR_READY" title="zymase's lint found no problems in the draft">
        lint ok
      </span>
    );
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
 * last updated unless `brief`, or "not posted" (nothing when `brief`).
 */
function Issue({ part, brief = false }) {
  if (!part.issue) return brief ? null : <span className="muted">not posted</span>;
  return (
    <>
      {part.issueUrl ? (
        <a href={part.issueUrl} target="_blank" rel="noreferrer">
          #{part.issue}
        </a>
      ) : (
        <span>#{part.issue}</span>
      )}
      {!brief && <GithubTimes createdAt={part.issueCreatedAt} updatedAt={part.issueUpdatedAt} />}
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
 * A form's option fields (ui/src/options.mjs), the options `zymase
 * <subcommand>` takes with the CLI's defaults: ticks first, then runner
 * (Claude Code or Codex), model and effort (dropdowns), budget and repairs
 * under an "Options" that opens. The runner chosen sets the models offered and
 * whether there is a budget (shownFields), and changing it resets the model
 * (withValue). `extra` adds to a tick's label;
 * a tick named in `locked` shows that value, ticked or not, and is disabled.
 */
function OptionFields({ fields, values, setValues, extra = {}, locked = {} }) {
  const shown = shownFields(fields, values);
  const set = (name, value) => setValues(withValue(values, name, value));
  const input = (f) =>
    f.kind === "bool" ? (
      <label key={f.name} className="check">
        <input
          type="checkbox"
          disabled={f.name in locked}
          checked={Boolean(f.name in locked ? locked[f.name] : values[f.name])}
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
  const more = shown.filter((f) => f.more);
  return (
    <>
      {shown.filter((f) => !f.more).map(input)}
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
 * Draft's options (ask, post, runner, model, effort, budget), under the bundle. Draft again
 * (`again`) sends force, so it says first what it overwrites (the drafts in
 * .factory/packets/ drafted from the idea, `<key>.md` and any drafted with
 * it), and that unsaved edits here are lost. While the idea has unsaved edits
 * (`ideaDirty`), its button says it saves them first ("Save and draft").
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
          Drafting again overwrites the drafts in .factory/packets/ drafted from this idea (
          {bundleKey}.md and any drafted with it).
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

/**
 * Revise's comment box and its options (ask, post, runner, model, effort,
 * budget), under the packet it revises; it starts a `revise` job on the
 * draft's key, its file name without `.md` (reviseTarget). The runner starts
 * on `runner`, the one that last worked on the draft, or Claude Code when it
 * is null.
 */
function ReviseForm({ runner, dirty, onStart, onCancel }) {
  const fields = workFields("revise");
  const [comment, setComment] = useState("");
  const [values, setValues] = useState(() => ({
    ...initialValues(fields),
    runner: runner ?? "claude",
  }));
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
 * Asks before starting a `post` job: posting writes to GitHub, where others
 * see it; it says whether it writes to the packet's issue or opens a new one.
 * Post asks nothing more and has no options, so its `opts` are `{}`.
 */
function PostConfirm({ part, dirty, onPost, onCancel }) {
  return (
    <div className="inline-form confirm">
      <p>
        {part.issue
          ? `Write this draft to issue #${part.issue} on GitHub?`
          : "Open a new GitHub issue, labelled factory, from this draft?"}{" "}
        <span className="muted">Others with access to the repository will see it.</span>
      </p>
      <div className="buttons">
        <button type="button" className="primary" onClick={() => onPost(jobOpts("post", {}))}>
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
 * Build's options, under the part: post (ticked: push and open the PR, a
 * draft unless the run is PR_READY), force (after an earlier run), and runner, model, effort, budget and repairs
 * under "Options"; the button says "Build and open a PR" or "Build locally".
 * An earlier run is the part's `run`, or a worktree or branch the server says
 * a run of `issue` left: a run that stopped before writing its result.json
 * leaves those but no `run`, and build will not start over them without force.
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
 * The name a bundle's draft has in .factory/packets/: its draft's key,
 * else its local idea's, else its key (a bundle with an ID is keyed by it).
 */
function draftKeyOf(bundle) {
  const part = bundle.parts.find((p) => p.file);
  if (part) return reviseTarget(part.file);
  if (bundle.idea?.kind === "local") return bundle.idea.file.replace(/\.md$/, "");
  return bundle.key;
}

/**
 * The bundle's own actions, above its packet; none for an archived bundle. At
 * `idea`: "Draft…" (a `draft` job on the idea's file or issue number) and,
 * for an issue with no draft here, "Check" and "Build…" on its number, so an issue
 * written by hand from the Factory task template can be checked and built
 * without a draft. With a draft and an idea to draft from (a local idea or an
 * issue): Draft again's form once "Draft again…" is chosen from the view's "⋯"
 * (`action` "again"; the view holds `action`), the same options sent with
 * force, which overwrites the drafts. Starting a job leaves you where you are, even a draft that may
 * ask a question: the form closes, or stays open if the job could not start
 * (the error shows in the view), and the job is in the Jobs list at once.
 *
 * `dirty` is whether the draft has unsaved edits, for Draft again's warning;
 * `ideaDirty` whether the idea has, which Draft and Draft again save first with
 * `saveIdea`, starting no job when that fails.
 */
function BundleActions({ bundle, action, setAction, start, dirty, ideaDirty = false, saveIdea }) {
  const idea = bundle.idea;
  const source =
    idea?.kind === "local" ? idea.path : idea?.kind === "issue" ? String(idea.number) : "";
  const issueIdea = bundle.stage === "idea" && idea?.kind === "issue";
  const canDraft = bundle.stage === "idea" && Boolean(source);
  const canDraftAgain = bundle.parts.some((p) => p.file) && Boolean(source);
  if (!canDraft && !canDraftAgain && !issueIdea) return null;
  const toggle = (name) => setAction(action === name ? null : name);
  return (
    <>
      {(canDraft || issueIdea) && (
        <div className="buttons bundle-actions">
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
        </div>
      )}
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
 * Archive's confirm (once "Archive (not planned)…" is chosen from the view's
 * "⋯": `asking`) and Unarchive, for a bundle with an ID or an issue as
 * its idea (archiveTargetOf; one with no ID whose idea is a local file cannot
 * be archived). Archiving asks first: the bundle leaves the Bundles board, and
 * its issues are closed on GitHub as not planned, its PRs left alone. It then
 * archives it as `zymase archive` does (POST /api/bundles/archive, by ID, or
 * by issue for an issue bundle with no ID, which mints it a record) and shows
 * any issue it could not close. An archived bundle shows its archived time;
 * Unarchive clears `archived`, giving back the stage its parts give it and its
 * actions, and does not reopen the issues, as the view says.
 */
function ArchiveControls({ bundle, asking, setAsking, onDone, setError }) {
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
      ) : null}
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
 * A draft's or a local idea's editor ("Edit…"), in a modal over the bundle.
 * Save writes the file and closes; Close (or Esc) keeps unsaved edits, which
 * the part's line (or the idea) marks "unsaved", with a Save beside "Edit…";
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
 * The bundle's packet, in a box that is always shown. Its head: the title,
 * and under it its issue's number, what it waits on (partWaitsOn, from the
 * open issues and `drafts`, the sibling drafts it names that are not posted
 * yet: "waits on #164, draft Faster builds") and lint; its status is in the
 * view's heading (bundleStatus), not here. Then its step (PartStep:
 * what to decide or do now, such as "PR #166 is ready: review it and merge it
 * on GitHub.", with its buttons), then its packet, always shown, not folded,
 * headed by a line ("Packet", or "Details" with no step) with its file path
 * and when the draft was last modified: its issue
 * with when it was opened and updated, its run (state, reasons, cost,
 * finished time) and PR with theirs, its tools (PartButtons), its images,
 * then its draft rendered as Markdown (Markdown.jsx, which makes no raw HTML)
 * across the view's width. Check, Revise and Post act on the file, so
 * they save unsaved edits first ("Save and check"). After each job waits or
 * ends (`version`) the draft is read again: an unedited editor takes the new
 * text, and an edited one says the file changed and offers to load it.
 * Build… shows at `posted` and `built` on a packet with an issue.
 * A packet whose build is on the build queue (`queued`, its GET /api/queue
 * entry; given only over the board) shows "Queued" and why it waits under its
 * head, with Unqueue (`onUnqueue`); the queue runs only while `zymase ui` runs.
 * `card` is the board's card for the packet's bundle (given only over the
 * board), passed with `onStep` to PartStep for its Approve.
 * An archived bundle's packet shows its text read-only, with no actions.
 * Each running or waiting job of the packet (partJobs: a build, post or check
 * of it) has a pill (JobPill, "build · running") linking to the job's view:
 * beside the step's sentence, or in the head when there is no step (an
 * archived bundle).
 * While a post of it runs or waits (isPosting), its Post buttons (Post…,
 * Update issue…) are disabled (`posting`, given to PartStep and PartButtons).
 */
function PartPanel({
  part,
  bundle,
  jobs = [],
  drafting = false,
  openIssues = new Set(),
  drafts = [],
  start,
  onDirty,
  onSaved,
  setError,
  version,
  queued = null,
  onUnqueue,
  card = null,
  onStep,
}) {
  const [text, setText] = useState(null);
  const [saved, setSaved] = useState(null);
  const [onDisk, setOnDisk] = useState(null);
  const [action, setAction] = useState(null);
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
        // A draft can be deleted (by draft again, say); the reloaded list drops it.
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
  /** Saves, then starts the job; resolves the job, or nothing if either failed. */
  const saveThenStart = async (spec) => {
    if (await save()) return start(spec);
  };
  const loadDisk = () => {
    setText(onDisk);
    setSaved(onDisk);
    setOnDisk(null);
  };
  const target = part.file ? reviseTarget(part.file) : "";
  const canBuild = (bundle.stage === "posted" || bundle.stage === "built") && part.issue;
  const archived = bundle.stage === "archived";
  const fromIssue = part.file ? imagesFromIssue(part.file) : null;
  const toggle = (name) => setAction(action === name ? null : name);

  const lintProblems = part.lint && (part.lint.missing.length > 0 || part.lint.warnings.length > 0);
  const waitsOn = partWaitsOn(part, openIssues, drafts);
  const step = partStep(part, bundle, jobs, drafting, waitsOn);
  const pills = partJobs(part, jobs).map((job) => <JobPill key={job.id} job={job} />);
  const posting = isPosting(part, jobs);

  return (
    <section className="editor part-panel">
      <div className="part-head">
        <span className="part-line">
          <span className="part-title" title={part.path ?? undefined}>
            {part.title || part.file || `#${part.issue ?? ""} (no draft here)`}
          </span>
          <span className="part-facts small">
            {part.issue != null && <Issue part={part} brief />}
            {waitsOn.length > 0 && (
              <span className="blocked-note">waits on {waitsOn.join(", ")}</span>
            )}
            <Lint lint={part.lint} />
            {dirty && <span className="badge unsaved">unsaved</span>}
            {!step && pills.length > 0 && <span className="job-pills">{pills}</span>}
          </span>
        </span>
      </div>
      {queued && (
        <div className="part-queued small">
          <span className="queued-note">{queuedText(queued)}</span>
          <span className="muted">The queue runs only while zymase ui runs.</span>
          <button type="button" onClick={onUnqueue}>
            Unqueue
          </button>
        </div>
      )}
      {step && (
        <PartStep
          step={step}
          pills={pills}
          part={part}
          canBuild={canBuild}
          action={action}
          toggle={toggle}
          setAction={setAction}
          start={start}
          saveThenStart={saveThenStart}
          dirty={dirty}
          posting={posting}
          approve={card ? stepButton(card, jobs) : null}
          onApprove={() => card && onStep?.(card.key)}
        />
      )}
      <div className="part-packet">
        <p className="part-packet-head small">
          {step ? "Packet" : "Details"}
          {part.path && (
            <span className="muted">
              {" "}
              {part.path}
              {part.modifiedAt != null && ` · modified ${dateTime(part.modifiedAt)}`}
            </span>
          )}
        </p>
        {(part.issue != null || part.run || part.pr) && (
          <p className="small part-github">
            {part.issue != null && (
              <span>
                issue <Issue part={part} />
              </span>
            )}
            {(part.run || part.pr) && (
              <span>
                {part.run ? "run " : "PR "}
                <RunCell run={part.run} pr={part.pr} />
              </span>
            )}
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
            canBuild={canBuild && !step}
            save={save}
            saveThenStart={saveThenStart}
            start={start}
            onEdit={() => setEditing(true)}
            stepPosts={step?.kind === "post"}
            posting={posting}
          />
        )}
        {part.file && (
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
      </div>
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
    </section>
  );
}

/**
 * The top of the packet: its step (bundle-view.mjs partStep), the one thing
 * to decide or do about it now, as a sentence with a detail line under it and
 * the step's buttons. An open PR: "Review PR #n ↗" (opens it on GitHub, where
 * it is merged) and "Build again…" for when it is wrong; a packet to build or
 * build again: its buildLabel (Build… or "Build again…"); one whose build
 * waits on an issue or draft to merge:
 * "Build anyway…"; a draft: Post…. Build… and Post… open their forms here.
 * Beside the sentence, `pills`: a JobPill for each running or waiting job of
 * the packet (partJobs), such as "Building now." then "build · running", each
 * linking to the job's view. While a post of it runs or waits (`posting`),
 * Post… is disabled and its form not shown, and the step says "Posting now.".
 * Beside a build step ("build" or "wait"), when `approve` (the card's
 * stepButton, from PartPanel's board card) is an Approve ("Approve…", or
 * "Approve, and build once #n is merged…"), a button with its label calls
 * `onApprove`, which opens the board's step dialog for the card (the same
 * dialog a drop opens), where Approve puts the build on the build queue.
 * Build… and Build anyway… still open their inline form, which starts a
 * build at once.
 */
function PartStep({
  step,
  pills = [],
  part,
  canBuild,
  action,
  toggle,
  setAction,
  start,
  saveThenStart,
  dirty,
  posting = false,
  approve = null,
  onApprove,
}) {
  const label = step.kind === "wait" ? "Build anyway…" : buildLabel(part);
  const button = (name, label, primary, disabled = false) => (
    <button
      type="button"
      className={[primary && "primary", action === name && "active"].filter(Boolean).join(" ")}
      disabled={disabled}
      title={disabled ? "Being posted now" : undefined}
      onClick={() => toggle(name)}
    >
      {label}
    </button>
  );
  return (
    <div className={`part-step step-${step.kind}`}>
      <p className="part-step-text">
        {step.text}
        {pills.length > 0 && <span className="job-pills">{pills}</span>}
      </p>
      {step.detail && <p className="muted small part-step-detail">{step.detail}</p>}
      <div className="buttons part-step-buttons">
        {step.kind === "pr" && part.pr && (
          <a className="button primary" href={part.pr.url} target="_blank" rel="noreferrer">
            Review PR #{part.pr.number} ↗
          </a>
        )}
        {canBuild &&
          step.kind !== "none" &&
          step.kind !== "post" &&
          button("build", label, step.kind === "build")}
        {(step.kind === "build" || step.kind === "wait") && approve?.approve && (
          <button type="button" onClick={onApprove}>
            {approve.label}
          </button>
        )}
        {step.kind === "post" && button("post", "Post…", true, posting)}
      </div>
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
      {action === "post" && step.kind === "post" && !posting && (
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
    </div>
  );
}

/**
 * The packet's tools, under its step (PartStep), which holds Build… and
 * Post…: Edit, Save, Check and Revise on its draft, then, on a posted draft,
 * "Update issue…", which posts the draft to its issue again. With no step
 * Build… comes first here, when the packet can be built (`canBuild`). While a
 * post of it runs or waits (`posting`), Post… and "Update issue…" are
 * disabled and the post form is not shown.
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
  stepPosts,
  posting = false,
}) {
  const check = "Check";
  const canPost = part.file;
  return (
    <>
      <div className="buttons">
        {canBuild && (
          <button
            type="button"
            className={action === "build" ? "active" : ""}
            onClick={() => toggle("build")}
          >
            {buildLabel(part)}
          </button>
        )}
        {canPost && !part.issue && !stepPosts && (
          <button
            type="button"
            className={action === "post" ? "active" : ""}
            disabled={posting}
            title={posting ? "Being posted now" : undefined}
            onClick={() => toggle("post")}
          >
            Post…
          </button>
        )}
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
          </>
        )}
        {canPost && part.issue != null && (
          <button
            type="button"
            className={action === "post" ? "active" : ""}
            disabled={posting}
            title={posting ? "Being posted now" : undefined}
            onClick={() => toggle("post")}
          >
            Update issue…
          </button>
        )}
      </div>
      {action === "revise" && (
        <ReviseForm
          runner={part.runner}
          dirty={dirty}
          onStart={({ comment, opts }) =>
            saveThenStart({ command: "revise", target, comment, opts }).then(
              (job) => job && setAction(null),
            )
          }
          onCancel={() => setAction(null)}
        />
      )}
      {action === "post" && !stepPosts && !posting && (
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
      {action === "build" && canBuild && (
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
 * idea into .factory/ideas/, as `zymase idea "..."` does, uploads its images
 * (to `.factory/ideas/<key>.images/`) once it is written, and, with "Start
 * drafting right away" ticked (off each time the form opens; it picks the
 * button and line, newIdeaCopy), starts its draft with draft's default
 * options through `onStart`. The new card shows at the top of Ideas (or in
 * Drafting, with its draft); the board stays open and the idea's view does
 * not open. `onAdded` is called once the idea is written (to
 * load the board again), with whether the form is done: it is not when the
 * images were refused. In that case the saved idea stays visible and
 * read-only. The user can retry the upload without creating another idea,
 * or close the form without drafting. A draft that does not start is said through `onDraftError`, as the
 * idea is written. Cmd-Enter or Ctrl-Enter adds; Escape (or the dialog's own
 * cancel) and Cancel ask before discarding text or files. It opens with showModal() at
 * once, as StepDialog is, so focus moves into it, to its textarea.
 */
function NewIdeaDialog({ onStart, onAdded, onDraftError, onCancel }) {
  const dialog = useRef(null);
  const [text, setText] = useState("");
  const [files, setFiles] = useState([]);
  const [draftNow, setDraftNow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const textarea = useRef(null);
  const [saved, setSaved] = useState(null);
  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
    textarea.current?.focus();
  }, []);
  const copy = newIdeaCopy(draftNow, Boolean(saved));
  const blank = !text.trim();
  // Protect this form from watch restarts, page reloads and hash navigation too.
  const dirty = (!saved && !blank) || files.length > 0;
  useEffect(() => {
    setDirty("new-idea", dirty);
    return () => setDirty("new-idea", false);
  }, [dirty]);
  const cancel = () => {
    if (busy) return;
    if (saved || !dirty || window.confirm("Discard this unsaved idea?")) onCancel();
  };
  const add = async (event) => {
    event.preventDefault();
    if (blank || busy || (saved && !files.length)) return;
    setBusy(true);
    setError("");
    let idea = saved;
    try {
      idea ??= await api("/api/ideas", { method: "POST", body: { text } });
      if (files.length) await upload(imagesPath("ideas", idea.file), files);
    } catch (e) {
      if (idea) {
        setSaved(idea);
        onAdded(false);
      }
      setError(e.message);
      setBusy(false);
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
    <dialog
      ref={dialog}
      className="new-idea-dialog"
      aria-labelledby="new-idea-title"
      onCancel={(event) => {
        event.preventDefault();
        cancel();
      }}
    >
      <form
        onSubmit={add}
        onKeyDown={(e) => {
          const key = newIdeaKey(e);
          if (key === "add") {
            e.preventDefault();
            if (!blank && !busy) e.currentTarget.requestSubmit();
          } else if (key === "cancel") {
            e.preventDefault();
            cancel();
          }
        }}
      >
        <h2 id="new-idea-title">{saved ? "Idea saved" : "New idea"}</h2>
        {saved && (
          <p role="status">
            The image upload failed. Retry with the selected images or choose different files.
            Closing keeps the idea in Ideas without starting a draft.
          </p>
        )}
        <label>
          <strong>{NEW_IDEA_PROMPT}</strong>
          <textarea
            ref={textarea}
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={4}
            readOnly={Boolean(saved)}
            disabled={busy}
          />
          {!saved && <span className="muted small">{NEW_IDEA_HINT}</span>}
        </label>
        <div className="add-images">
          <label>
            Images (up to 10, 10 MB each)
            <input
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
        {(!saved || draftNow) && <p className="muted small">{copy.note}</p>}
        <div className="buttons">
          <button
            type="submit"
            className="primary"
            disabled={blank || busy || (saved && !files.length)}
          >
            {busy ? "Saving…" : copy.button}
          </button>
          <button type="button" disabled={busy} onClick={cancel}>
            {saved ? "Close" : "Cancel"}
          </button>
        </div>
        <ErrorNote message={error} onDismiss={() => setError("")} />
      </form>
    </dialog>
  );
}

/**
 * What the Bundles board and a bundle's view are made from: the ideas, drafts,
 * runs, PRs and bundle records, loaded again as jobs wait or end and as the
 * server's copy of GitHub changes (the issues and PRs come from that copy;
 * GET /api/prs for the PRs). `refresh` ("Refresh from GitHub") asks the server
 * to read GitHub again. Also the job view's, to name a job's bundle and issue,
 * and the Merged and Archived screens'.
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

  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    setRefreshing(true);
    try {
      await refreshGithub();
      load();
    } catch (e) {
      setError(e.message);
    } finally {
      setRefreshing(false);
    }
  };

  return { sources, error, setError, load, refresh, refreshing };
}

/** A manual sync with feedback while GitHub is being queried. */
export function RefreshButton({ refresh, refreshing }) {
  return (
    <button
      type="button"
      className="refresh"
      disabled={refreshing}
      onClick={refresh}
      title="Refresh from GitHub"
      aria-label={refreshing ? "Refreshing from GitHub" : "Refresh from GitHub"}
    >
      <Icon name="refresh" size={17} />
      <span>{refreshing ? "Refreshing…" : "Refresh"}</span>
    </button>
  );
}

/**
 * The build queue (GET /api/queue) for the board: `queue`, its entries
 * (empty until loaded, or when it cannot be read), and `load`, which reads
 * it again. Read each time the board's `sources` (useSources) load: at the
 * start, each time a job starts waiting or ends, and each time the server's
 * copy of GitHub changes. The queue runs only while `zymase ui` runs.
 */
function useQueue(sources) {
  const [queue, setQueue] = useState([]);
  const load = useCallback(() => {
    buildQueue()
      .then(setQueue)
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (sources) load();
  }, [sources, load]);
  return { queue, load };
}

/**
 * The load's errors, above the board, a bundle's view, Merged and Archived,
 * and a notice when the server's copy of GitHub is not kept in sync. When gh
 * fails to list the issues or the PRs, its error shows and the rest is still
 * listed (the server keeps the PRs it last listed).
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
 * Drafting, Ready to Build, Building, Ready to Merge) and a card per bundle;
 * a draft not posted yet sits in Ready to Build with Post as its step, and
 * Build once it has an issue; merged bundles are on the Merged screen
 * instead, linked from the header. Clicking a card opens its
 * bundle's view in a modal over the board (BundleModal), at `#/bundles/<id>`
 * (`openBundle`), so the modal has a link of its own and Back closes it; the
 * open bundle's card is highlighted. A card's step button (stepButton:
 * "Draft…", "Post…", "Approve…", "Approve, and build once #n is merged…",
 * "Build again…"), or the bundle view's Approve, opens that step's confirm
 * dialog (StepDialog); dragging stays as a shortcut: dragging an idea to
 * Drafting or a posted packet from Ready to Build to Building opens the same
 * dialog (any other drop snaps back);
 * jobs start through `onStart`. The dialog's Approve puts a Ready to Build
 * packet's build on the build queue (useQueue, GET /api/queue) instead: the
 * card stays in Ready to Build marked Queued, with why it waits, until the
 * server starts its build, and its packet in the bundle modal has Unqueue.
 * The queue runs only while `zymase ui` runs. "+ New idea" opens its form in a modal over
 * the board; the idea it adds shows on the board, which stays open.
 * A waiting job's "Answer n questions" (on its card), and the header's "n waiting on you" (the job that has waited longest),
 * open the answer drawer over the board; `onJobsChanged` refreshes the job
 * list once it has answered or stopped a job. The header has "Bundles", "n
 * waiting on you" (when any job waits), a filter, refresh and "+ New idea".
 * Counts reflect the filter. Adding an idea clears it and returns to the first
 * column so the new card can be found.
 */
export function Work({ jobsVersion, jobs, onStart, onJobsChanged, openBundle, onBundleTitle }) {
  const data = useSources(jobsVersion);
  const { sources, error, setError, load, refresh } = data;
  const { queue, load: loadQueue } = useQueue(sources);
  const [query, setQuery] = useState("");
  const boardRef = useRef(null);
  // Whether the "+ New idea" form is open, and why a new idea's draft did not start.
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState("");
  // The key of the card being dragged; and the card whose step's dialog is
  // open, `{ key, via }`, opened by a drop ("drop") or a click ("click").
  const [dragged, setDragged] = useState(null);
  const [stepping, setStepping] = useState(null);
  // The id of the job whose questions the answer drawer shows.
  const [answering, setAnswering] = useState(null);

  const all = sources ? bundles(sources) : [];
  const open = Object.keys(sources?.ideas.issueTimes ?? {}).map(Number);
  const { top } = board(all, jobs ?? [], open, queue);
  const waiting = waitingCount(jobs ?? []);
  const cards = COLUMNS.flatMap((c) => top[c].cards);
  const filtering = Boolean(query.trim());
  const cells = Object.fromEntries(
    COLUMNS.map((c) => [
      c,
      filtering ? top[c].cards.filter((card) => matchesCard(card, query)) : top[c].cards,
    ]),
  );
  const visible = COLUMNS.flatMap((c) => cells[c]);
  // On narrow screens the first match can be several columns offscreen.
  // Keep empty columns in place as drop targets during a search.
  const firstResult = filtering ? visible[0]?.column : null;
  useEffect(() => {
    const board = boardRef.current;
    const column = firstResult && board.querySelector(`.${firstResult}`);
    board.scrollTo(column?.offsetLeft ?? 0, 0);
  }, [firstResult]);
  // The open bundle's key, whatever names it in the address (ID, key or issue).
  const selected = openBundle ? (findBundle(all, openBundle)?.key ?? null) : null;
  const steppingCard = cards.find((c) => c.key === stepping?.key) ?? null;
  const selectedCard = cards.find((c) => c.key === selected) ?? null;
  const onStep = (key) => setStepping({ key, via: "click" });
  const drag = {
    dragged,
    onDrag: setDragged,
    onDrop: (key) => setStepping({ key, via: "drop" }),
  };
  const select = (card) => {
    const open = card.bundle.id ?? card.bundle.key;
    window.location.hash = routeHash({ screen: "bundles", open });
  };
  const closeModal = () => {
    window.location.hash = routeHash({ screen: "bundles" });
  };
  const longest = firstWaiting(jobs ?? []);
  const answerJob = (jobs ?? []).find((j) => j.id === answering);
  const answerCard = cards.find((c) => c.jobs.some((j) => j.id === answering)) ?? null;
  // A job of a bundle with no card (archived or merged): its bundle stands in.
  const answerBundle = answerCard?.bundle ?? (answerJob ? findBundle(all, answerJob.ref) : null);
  const answerPlace = answerCard ?? (answerBundle ? { bundle: answerBundle, part: null } : null);

  return (
    <section className="board-screen">
      <div className="heading">
        <h2>
          Bundles
          {sources && <span className="count">{visible.length}</span>}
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
        <div className="board-tools">
          <label className="search">
            <Icon name="search" size={17} />
            <input
              type="search"
              placeholder="Search bundles"
              aria-label="Search bundles"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                boardRef.current.scrollTop = 0;
              }}
            />
          </label>
          <RefreshButton refresh={refresh} refreshing={data.refreshing} />
          <button
            type="button"
            className="primary"
            disabled={adding}
            onClick={() => {
              setAddError("");
              setAdding(true);
            }}
          >
            <Icon name="plus" size={17} /> New idea
          </button>
        </div>
      </div>
      <SourceErrors sources={sources} error={error} setError={setError} />
      <ErrorNote message={addError} onDismiss={() => setAddError("")} />
      {!sources && !error && <p className="muted">Loading…</p>}
      {sources && !cards.length && <p className="muted">Add an idea to start your first bundle.</p>}
      {cards.length > 0 && !visible.length && (
        <p role="status">
          No matching bundles.{" "}
          <button type="button" className="link" onClick={() => setQuery("")}>
            Clear search
          </button>
        </p>
      )}
      <div className="board" ref={boardRef}>
        {sources && (!filtering || visible.length > 0) && (
          <BoardCells
            cells={cells}
            filtering={filtering}
            selected={selected}
            onSelect={select}
            onAnswer={setAnswering}
            onStep={onStep}
            jobs={jobs ?? []}
            {...drag}
          />
        )}
      </div>
      {openBundle && (
        <BundleModal
          key={`bundle:${openBundle}`}
          bundleKey={openBundle}
          onStart={onStart}
          onTitle={onBundleTitle}
          jobsVersion={jobsVersion}
          onClose={closeModal}
          data={data}
          jobs={jobs ?? []}
          queue={queue}
          onQueueChanged={loadQueue}
          card={selectedCard}
          onStep={onStep}
        />
      )}
      {steppingCard && (
        <StepDialog
          key={`step:${steppingCard.key}`}
          card={steppingCard}
          cards={cards}
          jobs={jobs ?? []}
          via={stepping.via}
          onStart={onStart}
          onApproved={loadQueue}
          onClose={() => setStepping(null)}
        />
      )}
      {adding && (
        <NewIdeaDialog
          onStart={onStart}
          onAdded={(done) => {
            if (done) setAdding(false);
            setQuery("");
            boardRef.current?.scrollTo(0, 0);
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
 * The board's row of cells: a cell per column, each with its cards. A cell is a
 * drop target only for the card being dragged
 * (`dragged`) when dropStep allows the move; any other
 * drop is refused and the browser snaps the card back. While a card is
 * dragged only the cell it may be dropped on is highlighted. A drop calls
 * `onDrop` with the card's key, which opens the step's confirm dialog, and
 * moves nothing: the card's column follows from the board's data, so it
 * moves with the board's next reload once the job starts. Dragging is by
 * mouse only, a shortcut; the keyboard path is the card's step button
 * (`onStep` with the card's key, opening the same dialog; stepButton, from
 * the card and the job list `jobs`) and the bundle view's Approve. A card is
 * `selected` (highlighted) while its bundle's modal is open; clicking one
 * calls `onSelect` with the card.
 */
function BoardCells({
  cells,
  filtering,
  selected,
  onSelect,
  onAnswer,
  onStep,
  jobs,
  dragged,
  onDrag,
  onDrop,
}) {
  const [over, setOver] = useState(null);
  const moving =
    dragged == null
      ? null
      : (COLUMNS.flatMap((c) => cells[c]).find((card) => card.key === dragged) ?? null);
  const allowed = (c) => moving != null && dropStep(moving, c) != null;
  return (
    <div className="board-row">
      {COLUMNS.map((c) => (
        <section
          key={c}
          aria-label={COLUMN_TITLES[c]}
          className={`board-cell ${c} ${over === c && allowed(c) ? "drop-target" : ""}`}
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
          <h3>
            <Icon name={c} size={18} />
            {COLUMN_TITLES[c]}
            <span className="count">{cells[c].length}</span>
          </h3>
          {!cells[c].length && (
            <div className="empty-column">
              <Icon name={c} size={25} />
              {filtering ? "No matches" : EMPTY_COLUMN[c]}
            </div>
          )}
          {cells[c].map((card) => (
            <BoardCard
              key={card.key}
              card={card}
              selected={selected === card.bundle.key}
              onSelect={() => onSelect(card)}
              onAnswer={onAnswer}
              onStep={onStep}
              jobs={jobs}
              onDrag={onDrag}
            />
          ))}
        </section>
      ))}
    </div>
  );
}

const EMPTY_COLUMN = {
  ideas: "No ideas yet",
  drafting: "No drafts in progress",
  toBuild: "Nothing ready to build",
  building: "No builds in progress",
  toMerge: "Nothing ready to merge",
};

/**
 * A card's "blocked by" line: "#n" for each open issue its packet's Blocked
 * by names (`blockedBy`), then the title of each sibling draft not posted yet
 * that it names (`blockedByDrafts`), each linked to its bundle's view. It
 * sits under the card, outside its button, so its links can be followed.
 */
function BlockedBy({ card }) {
  const items = [
    ...card.blockedBy.map((n) => ({ key: `#${n}`, node: `#${n}` })),
    ...card.blockedByDrafts.map((d) => ({
      key: `draft:${d.key}`,
      node: (
        <a href={routeHash({ screen: "bundles", open: d.key })} draggable={false}>
          {d.title}
        </a>
      ),
    })),
  ];
  if (!items.length) return null;
  return (
    <p className="small blocked-note card-blocked-by">
      blocked by{" "}
      {items.map((item, i) => (
        <span key={item.key}>
          {i > 0 && ", "}
          {item.node}
        </span>
      ))}
    </p>
  );
}

/**
 * A queued build's state: "Queued" and why it waits, as the server gives it
 * ("Queued · conflicts with PR #12"), or "Queued · starts next" when nothing holds it.
 * @param {{ waiting: string | null }} queued
 */
const queuedText = (queued) => `Queued · ${queued.waiting ?? "starts next"}`;

/**
 * A job's pill: its command and state (jobPillText, as "build · running"),
 * amber while it waits, linking to the job's view (#/job/<id>); its title is
 * the job's command line, as the Jobs dropdown shows it. Not draggable, so
 * dragging it moves no card.
 */
function JobPill({ job }) {
  const line = `${job.command} ${job.target.split("/").pop()}${job.comment ? ` "${job.comment}"` : ""}`;
  return (
    <a
      className={`job-pill${job.state === "waiting" ? " waiting" : ""}`}
      href={routeHash({ screen: "job", id: job.id })}
      title={line}
      draggable={false}
    >
      {jobPillText(job)}
    </a>
  );
}

const cardDate = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

/**
 * A card: its title (cardTitle) and #n once posted; an amber border while a
 * job waits, and a dashed border when blocked. Draft IDs distinguish similar
 * titles. The footer shows the last update and the next action.
 * Shows "Queued" and why it waits (queuedText) while approved on the
 * build queue. Under it, the "blocked by" line (BlockedBy): the open issues
 * and the sibling drafts not posted yet that its packet names, each draft
 * linked to its bundle. Draggable: `onDrag` gets its key when a drag starts and
 * null when it ends. A card with a running or waiting job (liveJobs) has a
 * link for each (JobPill). The title opens the bundle. The PR and job links
 * are separate so they neither select nor drag the card.
 * A card with a waiting job also has "Answer n questions" beside it, which
 * calls `onAnswer` with the job's id, opening the answer drawer rather than
 * selecting the card. A card with a next step to confirm (stepButton, from
 * the card and the job list `jobs`) has a step button beside it ("Draft…",
 * "Post…", "Approve…", "Approve, and build once #n is merged…", "Build
 * again…"), not draggable, which calls `onStep` with the card's key, opening
 * the step's confirm dialog as a drop does. A queued card has none: it shows
 * Queued and why it waits, and Unqueue stays in the bundle view.
 */
function BoardCard({ card, selected, onSelect, onAnswer, onStep, jobs, onDrag }) {
  const waiting = card.jobs.find((j) => j.state === "waiting");
  const step = stepButton(card, jobs);
  const live = liveJobs(card.jobs);
  const blocked = card.blockedBy.length > 0 || card.blockedByDrafts.length > 0;
  const { part, bundle } = card;
  const issue = part ? part.issue : bundle.idea?.kind === "issue" ? bundle.idea.number : null;
  const identifier =
    issue != null ? `#${issue}` : part ? shortId(bundle.id ?? part.file ?? card.key) : "";
  const classes = [
    "card",
    card.waiting && "waiting",
    blocked && "blocked",
    card.queued && "queued",
    selected && "selected",
  ].filter(Boolean);
  return (
    <article className={classes.join(" ")}>
      <button
        type="button"
        className="card-open"
        aria-haspopup="dialog"
        onClick={onSelect}
        draggable
        onDragStart={(e) => {
          e.dataTransfer.setData("text/plain", card.key);
          e.dataTransfer.effectAllowed = "move";
          onDrag(card.key);
        }}
        onDragEnd={() => onDrag(null)}
      >
        {identifier && (
          <span className="identifier">
            {issue == null && (
              <>
                <Icon name="file" size={13} />
                Draft{" "}
              </>
            )}
            {identifier}
          </span>
        )}
        <span className="card-title">{cardTitle(card)}</span>
        {card.queued && <span className="small queued-note">{queuedText(card.queued)}</span>}
      </button>
      <BlockedBy card={card} />
      {part?.pr?.state === "OPEN" && (
        <a className="card-pr" href={part.pr.url} target="_blank" rel="noreferrer">
          <Icon name="toMerge" size={14} />
          PR #{part.pr.number}
          <Icon name="external" size={13} />
        </a>
      )}
      {live.length > 0 && (
        <div className="job-pills">
          {live.map((job) => (
            <JobPill key={job.id} job={job} />
          ))}
        </div>
      )}
      <div className="card-footer">
        {bundle.updated != null && (
          <span title={`Updated ${dateTime(bundle.updated)}`} className="card-time">
            <Icon name="clock" size={13} />
            {cardDate.format(bundle.updated)}
          </span>
        )}
        {waiting && (
          <button type="button" className="card-answer small" onClick={() => onAnswer(waiting.id)}>
            {answerLabel(waiting)}
          </button>
        )}
        {step && (
          <button
            type="button"
            className="card-step small"
            aria-haspopup="dialog"
            aria-label={`${step.label} ${identifier} ${cardTitle(card)}`}
            onClick={() => onStep(card.key)}
          >
            {step.label.replace(/…$/, "")}
            <Icon name="arrow" size={14} />
          </button>
        )}
      </div>
    </article>
  );
}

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
 * do, its estimate (stepEstimate: the median time and cost of the last
 * ESTIMATE_RUNS jobs of the command that ended well, with how many runs that
 * is, or "No earlier <command> runs to go by"), "Up to $<budget>" where the
 * step has a budget (for Codex, that it has no spending cap), and its options as the bundle view's forms offer them
 * (build's force only after an earlier run or when one left a worktree or
 * branch; post has none), with a submit button and a cancel button: "Cancel, put it
 * back" when the dialog opened from a drop (`via` "drop"), "Cancel" when it
 * opened from a click (`via` "click": the card's step button or the bundle
 * view's Approve). A
 * refused build says why and offers "Build #n instead" in place of Build now.
 * A build with an Approve step (the plan's `queue`: a packet in Ready to Build
 * with an issue, blocked or not) has Approve beside Build now ("Approve, and build once #n is
 * merged" beside "Build #n instead" when refused), which puts the build, with
 * the options the form holds, on the build queue (POST /api/queue), calls
 * `onApproved` and closes; zymase starts it once nothing blocks or conflicts
 * with it, while `zymase ui` runs.
 */
function StepBody({ plan, via = "drop", onStart, onApproved, onCancel, onInstead }) {
  const { command, part, refusal } = plan;
  const left = useLeftovers(command === "build" && !refusal ? plan.target : null);
  const context = command === "build" ? { run: Boolean(part?.run) || left } : { again: false };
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
      await onStart({ command, target: plan.target, opts: jobOpts(command, values, context) });
      onCancel();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  const approve = async () => {
    setBusy(true);
    setError("");
    try {
      await approveBuild(Number(plan.queue.target), jobOpts("build", values, context));
      onApproved?.();
      onCancel();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };
  return (
    <form method="dialog" className="inline-form" onSubmit={submit}>
      <h3 id="step-title">{title}</h3>
      {refusal ? (
        <p className="error" role="alert">
          Issue #{plan.target} is {refusal.text}.
        </p>
      ) : (
        <>
          <ul className="step-does">
            {stepEffects(plan, values.post).map((d) => (
              <li key={d}>{d}</li>
            ))}
          </ul>
          <p className="muted">
            {estimateText(command, plan.estimate)}
            {values.runner === "codex"
              ? " Codex has no spending cap."
              : "budget" in values &&
                ` Up to $${values.budget}${command === "draft" ? " per round" : " for this run"}.`}
          </p>
          <OptionFields
            fields={fields}
            values={values}
            setValues={setValues}
            extra={command === "build" ? { force: values.post ? ", and close its PR" : "" } : {}}
          />
        </>
      )}
      {plan.queue && (
        <p className="muted small">
          Approve adds this build to the queue. It starts as soon as there are no blockers or
          conflicts while Zymase is running.
        </p>
      )}
      <ErrorNote message={error} onDismiss={() => setError("")} />
      <div className="buttons">
        <button type="submit" className="primary" disabled={busy}>
          {refusal
            ? refusal.offer
            : plan.queue
              ? "Build now"
              : command === "post"
                ? "Post to GitHub"
                : "Start"}
        </button>
        {plan.queue && (
          <button
            type="button"
            disabled={busy}
            title="Put the build on the queue; zymase starts it once nothing blocks or conflicts with it, while zymase ui runs"
            onClick={approve}
          >
            {plan.queue.label}
          </button>
        )}
        <button type="button" onClick={onCancel}>
          {via === "click" ? "Cancel" : "Cancel, put it back"}
        </button>
      </div>
    </form>
  );
}

/**
 * The confirm dialog for a card's next step (Draft, Post or Build), a modal
 * opened at once: focus moves into it, and Escape or the cancel button
 * closes it as Cancel. Submitting starts the job and closes it. A failed start
 * shows its error and keeps it open. A build blocked by an open issue is
 * refused, with "Build #n instead", which shows the build of #n: through its
 * card among `cards` when one is on the board, so it is refused in turn when
 * it is blocked too. Built from the card and the job list alone, so it can
 * open from a drop on the board (`via` "drop") or from a click (`via`
 * "click": the card's step button, or the bundle view's Approve), with the
 * same plan, options and buttons either way. A drop moves nothing: "Cancel,
 * put it back" leaves the card where it was, and a blocked packet dropped on
 * Building gets the refusal and stays in Ready to Build; opened by a click,
 * the cancel button reads "Cancel". A Ready to Build packet's build has
 * Approve too (a draft there with no issue has Post instead, and no Approve), which queues it (StepBody) and calls `onApproved`.
 */
function StepDialog({ card, jobs, cards = [], via = "drop", onStart, onApproved, onClose }) {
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
    <dialog
      ref={dialog}
      className="step-dialog"
      aria-labelledby={plan ? "step-title" : undefined}
      onClose={onClose}
    >
      {plan ? (
        <StepBody
          key={`${plan.command}:${plan.target}`}
          plan={plan}
          via={via}
          onStart={onStart}
          onApproved={onApproved}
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

/**
 * The editor of a bundle's local idea (`idea`, or null for none): its text,
 * whether it has unsaved edits, and `save`, which writes them with
 * PUT /api/ideas/:file (keeping its file name, even when its first line
 * changes, so its draft and bundle stay linked, and its bundle line) and then
 * calls `onSaved`, reloading the view with the new title and text, and
 * resolves whether the file holds the editor's text. Saving starts no draft. An unedited editor takes the idea's text each time
 * it is read again; an edited one keeps its edits. It is registered with
 * setDirty as `idea:<file>`, so leaving the screen or the page asks first.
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
 * One bundle's view, at `#/bundle/<key>`: just that bundle, with nothing of
 * the list (BundleBody says what it shows). `bundleKey` is a bundle's ID or
 * key, a draft file or an issue number (a job's ref); it opens whatever its
 * stage, archived too. It loads its own sources; BundleModal shows BundleBody
 * with the board's instead.
 */
export function BundleView(props) {
  const data = useSources(props.jobsVersion);
  return <BundleBody {...props} data={data} />;
}

/**
 * The "⋯" menu: a button opening a short list of `items` ({ label, onClick });
 * choosing one, Escape (which then does not close the modal around it) or a
 * click outside closes it.
 */
function MoreMenu({ items }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    const onPointer = (e) => {
      if (!ref.current?.contains(e.target)) setOpen(false);
    };
    // Captured first, so Escape closes the menu and not the modal around it.
    const onKey = (e) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);
  if (!items.length) return null;
  return (
    <div className="more-menu" ref={ref}>
      <button
        type="button"
        aria-label="More actions"
        aria-expanded={open}
        title="More actions"
        onClick={() => setOpen(!open)}
      >
        ⋯
      </button>
      {open && (
        <ul className="more-popover">
          {items.map((item) => (
            <li key={item.label}>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  item.onClick();
                }}
              >
                {item.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * A bundle ID shortened (shortId), which copies the whole ID when clicked;
 * its title is the whole ID.
 */
function CopyId({ id }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="link copy-id"
      title={`${id} (click to copy)`}
      onClick={() =>
        navigator.clipboard
          ?.writeText(id)
          .then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          })
          .catch(() => {})
      }
    >
      <code className="copy-id-code">{shortId(id)}</code>
      {copied && " copied"}
    </button>
  );
}

/**
 * The stage strip under a bundle's summary: the board's columns, then Merged
 * (stageCounts), with the stage its packet (or idea) is at highlighted.
 */
function StageStrip({ stages }) {
  return (
    <ol className="stage-strip">
      {stages.map((s) => (
        <li key={s.stage} className={s.count ? "stage here" : "stage"}>
          {s.title}
          {s.count > 0 && <span className="stage-count">{s.count}</span>}
        </li>
      ))}
    </ol>
  );
}

/**
 * A bundle's view (see BundleView) from `data`, what useSources gives, and
 * `jobs`, the job list. From the top:
 *
 * - its title and status (bundleStatus: its packet's status, such as
 *   "posted", "building" or "PR open", else "idea", "drafting" or
 *   "archived"), with "⋯" (MoreMenu: Refresh from GitHub, Draft
 *   again… when it has a draft and an idea to draft from, and Archive (not
 *   planned)… when it can be archived) and, given `onClose` (in BundleModal),
 *   Close; on its own page a link back to Bundles above;
 * - one small line: `created <date time>`, `updated <date time>` (each left
 *   out when not known) and its bundle ID shortened, which copies the ID;
 * - its summary (bundleSummary): its issue, or "not drafted yet" for an idea
 *   not being drafted, and the next step, such as "#164 · next: Build #164"
 *   (no next step while it waits on an open issue or a sibling draft not
 *   posted yet), then a pill (JobPill, "draft · running") for each running or waiting job
 *   of the bundle that does not name its packet (bundleJobs: a draft or
 *   revise), linking to the job's view; the packet's own jobs have their
 *   pills on the packet (PartPanel);
 * - the stage strip (StageStrip);
 * - Unarchive with when it was archived (an archived bundle), or the archive
 *   confirm once chosen from "⋯", and the bundle's actions (BundleActions:
 *   Draft…, an issue's Check and Build…, and
 *   Draft again's form once chosen from "⋯");
 * - its packet, when it has one (PartPanel, given the sibling drafts its
 *   Blocked by names that are not posted yet: draftBlockers);
 * - its idea, in a box closed at first once the bundle has a packet: a local
 *   idea's file and text rendered as Markdown, with Edit… and its images, or
 *   an issue's title and link.
 *
 * An archived bundle's idea is read-only, with no "Edit…", and it has no
 * actions. `onTitle` is called
 * with the bundle's title once it is loaded (the key if no bundle has it),
 * for the page title. `queue` is the build queue (GET /api/queue), given only
 * in BundleModal, over the board: a queued packet shows Queued, with why it
 * waits, and Unqueue (DELETE /api/queue/:issue, then `onQueueChanged`).
 * `card` is the board's card for the bundle, given only in BundleModal (the
 * standalone page, BundleView, has none, so no Approve): when it is this
 * bundle's card, its packet (PartPanel) gets it and `onStep`, for Approve.
 */
function BundleBody({
  bundleKey,
  onStart,
  onTitle,
  jobsVersion,
  onClose,
  data,
  jobs = [],
  queue = [],
  onQueueChanged,
  card = null,
  onStep,
}) {
  const { sources, error, setError, load, refresh } = data;
  // The bundle's draft, when it has unsaved edits, for Draft again's warning.
  const [dirtyParts, setDirtyParts] = useState(() => new Set());
  // The bundle action open ("draft", "again" or "build"), and whether the archive confirm is.
  const [action, setAction] = useState(null);
  const [archiving, setArchiving] = useState(false);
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
  const all = sources ? bundles(sources) : [];
  const current = sources ? findBundle(all, bundleKey) : undefined;
  const title = current ? bundleTitle(current) : bundleKey;
  const ideaEditor = useIdeaEditor(current?.idea ?? null, setError, load);
  useEffect(() => {
    if (sources) onTitle?.(title);
  }, [sources, title, onTitle]);
  const back = onClose ? null : (
    <a className="small" href={routeHash({ screen: "bundles" })}>
      ← Bundles
    </a>
  );

  const own = current ? jobs.filter((j) => j.ref && findBundle(all, j.ref) === current) : [];
  const drafting = isDrafting(own);
  const open = new Set(Object.keys(sources?.ideas.issueTimes ?? {}).map(Number));
  const archived = current?.stage === "archived";
  const canDraftAgain =
    current && !archived && current.parts.some((p) => p.file) && Boolean(draftSource(current));
  const canArchive = current && !current.archived && archiveTargetOf(current) !== null;
  const menu = [
    { label: "Refresh from GitHub", onClick: refresh },
    canDraftAgain && { label: "Draft again…", onClick: () => setAction("again") },
    canArchive && { label: "Archive (not planned)…", onClick: () => setArchiving(true) },
  ].filter(Boolean);
  // The bundle's one packet (or none), and the sibling drafts it names that are not posted yet.
  const packet = current?.parts[0] ?? null;
  const drafts = draftBlockers(packet, all);
  const local = current?.idea?.kind === "local" ? current.idea : null;
  const summary = current ? bundleSummary(current, own, jobs, open, drafts) : [];
  const summaryJobs = current ? bundleJobs(own, current.parts) : [];

  return (
    <section className="bundle-view">
      {back && <p>{back}</p>}
      <div className="heading">
        <h2>
          {title}
          {current && <span className="muted"> · {bundleStatus(current, own, jobs)}</span>}
        </h2>
        <div className="buttons">
          <MoreMenu items={menu} />
          {onClose && (
            <button type="button" onClick={onClose}>
              Close
            </button>
          )}
        </div>
      </div>
      {current && (
        <p className="muted small bundle-meta">
          {current.created != null && <span>created {dateTime(current.created)}</span>}
          {current.updated != null && <span>updated {dateTime(current.updated)}</span>}
          {current.id && (
            <span>
              bundle <CopyId id={current.id} />
            </span>
          )}
        </p>
      )}
      {(summary.length > 0 || summaryJobs.length > 0) && (
        <p className="bundle-summary">
          {summary.join(" · ")}
          {summaryJobs.map((job) => (
            <JobPill key={job.id} job={job} />
          ))}
        </p>
      )}
      {current && <StageStrip stages={stageCounts(current, own, jobs)} />}
      <SourceErrors sources={sources} error={error} setError={setError} />
      {!sources && !error && <p className="muted">Loading…</p>}
      {sources && !current && (
        <p className="muted">
          No bundle is named {bundleKey}. {back}
        </p>
      )}
      {current && (
        <div className="work-item">
          <ArchiveControls
            bundle={current}
            asking={archiving}
            setAsking={setArchiving}
            onDone={load}
            setError={setError}
          />
          {!archived && (
            <BundleActions
              key={`actions:${current.key}`}
              bundle={current}
              action={action}
              setAction={setAction}
              start={start}
              dirty={dirtyParts.size > 0}
              ideaDirty={ideaEditor.dirty}
              saveIdea={ideaEditor.save}
            />
          )}
          {packet && (
            <PartPanel
              key={packet.file ?? packet.run?.dir}
              part={packet}
              bundle={current}
              jobs={jobs}
              drafting={drafting}
              openIssues={open}
              drafts={drafts}
              start={start}
              onDirty={markDirty}
              onSaved={load}
              setError={setError}
              version={jobsVersion}
              queued={
                packet.issue != null ? (queue.find((e) => e.issue === packet.issue) ?? null) : null
              }
              onUnqueue={() =>
                unqueueBuild(packet.issue)
                  .then(() => onQueueChanged?.())
                  .catch((e) => setError(e.message))
              }
              card={card?.key === current.key ? card : null}
              onStep={onStep}
            />
          )}
          {current.idea && (
            <details className="idea-section" open={!current.parts.length || undefined}>
              <summary className="idea-summary">
                Idea
                {local && <span className="muted small"> · {local.path}</span>}
              </summary>
              {local &&
                (archived ? (
                  <Markdown text={local.text} className="idea-text" />
                ) : (
                  <>
                    <Markdown text={ideaEditor.text ?? local.text} className="idea-text" />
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
                      title={`Idea: ${local.title || local.file}`}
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
                ))}
              {local && (
                <Images
                  path={imagesPath("ideas", local.file)}
                  readOnly={archived}
                  version={jobsVersion}
                  onChanged={load}
                  setError={setError}
                />
              )}
              {current.idea.kind === "issue" && (
                <p>
                  <IdeaCell idea={current.idea} />
                </p>
              )}
            </details>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * A bundle's view (BundleBody) in a modal over the Bundles board, open while
 * the address is `#/bundles/<id>`. It shows the board's `data` (useSources),
 * so it opens with the bundle already loaded, and it has a fixed height, so
 * it does not jump as its images and drafts load. Close, Escape or a click on the backdrop
 * calls `onClose`, which moves the address back to `#/bundles`; the modal
 * stays open until the address changes, so leaving a draft with unsaved
 * edits asks first (App.jsx) and stays put if you cancel. It is given the
 * board's build `queue`, so a queued part shows Queued and Unqueue
 * (`onQueueChanged` reads the queue again after an Unqueue), and the board's
 * `card` for the bundle (null when it has none) with `onStep`, so a packet
 * that can be approved has Approve beside its build step, opening the board's
 * step dialog (StepDialog, rendered by Work above this modal) for the card.
 */
function BundleModal({
  bundleKey,
  onStart,
  onTitle,
  jobsVersion,
  onClose,
  data,
  jobs,
  queue,
  onQueueChanged,
  card = null,
  onStep,
}) {
  const dialog = useRef(null);
  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
  }, []);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the backdrop click has Escape as its keyboard path
    <dialog
      ref={dialog}
      className="bundle-dialog"
      aria-label="Bundle"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === dialog.current) onClose();
      }}
    >
      <BundleBody
        bundleKey={bundleKey}
        onStart={onStart}
        onTitle={onTitle}
        jobsVersion={jobsVersion}
        onClose={onClose}
        data={data}
        jobs={jobs}
        queue={queue}
        onQueueChanged={onQueueChanged}
        card={card}
        onStep={onStep}
      />
    </dialog>
  );
}
