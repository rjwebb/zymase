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
  draftSource,
  dropStep,
  jobPillText,
  liveJobs,
  splitParts,
  stepPlan,
  waitingCount,
} from "./board.mjs";
import {
  buildAllPlan,
  bundleJobs,
  bundleSummary,
  canBuildAll,
  isDrafting,
  partJobs,
  partStatus,
  partStep,
  partWaitsOn,
  postingParts,
  shortId,
  stageCounts,
} from "./bundle-view.mjs";
import { setDirty } from "./dirty.mjs";
import { ErrorNote } from "./ErrorNote.jsx";
import { Markdown } from "./Markdown.jsx";
import { NEW_IDEA_HINT, NEW_IDEA_PROMPT, newIdeaCopy, newIdeaKey } from "./new-idea.mjs";
import { initialValues, jobOpts, workFields } from "./options.mjs";
import { blockedWarnings, draftSummary, partNote, postSpec, reviewing } from "./review.mjs";
import { routeHash } from "./route.mjs";
import { reviseTarget } from "./targets.mjs";
import { createdUpdated, dateTime } from "./time.mjs";
import {
  archiveTargetOf,
  brainstormFields,
  brainstormLabel,
  brainstormOpts,
  brainstormTarget,
  bundles,
  draftLabel,
  findBundle,
  imagesFromIssue,
} from "./work.mjs";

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
 * the files picked with it. Shown under a local idea's text and in each open
 * part with a draft; a later part of a split shows its first part's images,
 * which every part shares (the server's images route). Read-only for an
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
 * <subcommand>` takes with the CLI's defaults: ticks first, then model and
 * effort (dropdowns of the claude CLI's aliases and effort levels), budget and
 * repairs under an "Options" that opens. `extra` adds to a tick's label;
 * a tick named in `locked` shows that value, ticked or not, and is disabled.
 */
function OptionFields({ fields, values, setValues, extra = {}, locked = {} }) {
  const set = (name, value) => setValues({ ...values, [name]: value });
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
 * Draft's options (ask, model, effort, budget), under the bundle. Draft again
 * (`again`) sends force, so it says first what it overwrites (the bundle's
 * drafts in .factory/packets/, `<key>.md` and any split parts), and that
 * unsaved edits here are lost. While the idea has unsaved edits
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

/**
 * Brainstorm's options (model, effort, budget: brainstormFields), under the
 * bundle. Its questions are asked in the answer drawer round after round
 * until "End and write the idea" there, after which the idea file is replaced
 * with the more detailed idea. While the idea has unsaved edits
 * (`ideaDirty`), its button says it saves them first ("Save and brainstorm").
 */
function BrainstormForm({ ideaDirty, onStart, onCancel }) {
  const fields = brainstormFields();
  const [values, setValues] = useState(() => initialValues(fields));
  return (
    <form
      className="inline-form"
      onSubmit={(e) => {
        e.preventDefault();
        onStart(brainstormOpts(values));
      }}
    >
      <p className="muted small">
        Brainstorm asks about the problem until you end it from the answer drawer, then replaces the
        idea with a more detailed one.
      </p>
      <OptionFields fields={fields} values={values} setValues={setValues} />
      <div className="buttons">
        <button type="submit" className="primary">
          {brainstormLabel({ ideaDirty })}
        </button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/**
 * Revise's comment box and its options (ask, model, effort, budget), under
 * the part it revises; it starts a `revise` job on the first part's issue
 * number or key (reviseTarget).
 */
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
 * Asks before starting a `post` job: posting writes to GitHub, where others
 * see it; it says whether it writes to the part's issue or opens a new one.
 * On any part of a split it offers to post every part without asking (yes);
 * a split with no part posted shows the review screen instead, which has no
 * Post… of its own, so in practice that is a split with a part posted.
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
 * Build's options, under the part: post (ticked: push and open the PR, a
 * draft unless the run is PR_READY), force (after an earlier run), and model, effort, budget and repairs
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
 * "Build all…"'s form, in the bundle view (BundleActions) and in a dialog
 * over the Bundles board (BuildAllDialog, from a bundle's row header): it
 * puts every part buildAllPlan picks on the build queue, never starting a
 * job itself. "stacked" (ticked at first) makes each part's PR build on the
 * part before it (`stackOn`, as `zymase build --stack-on`); while it is
 * ticked, post is forced on and shown ticked and disabled, since a stacked
 * part needs the part below it pushed. Then build's options (workFields
 * "build"; force when a part to build has an earlier run). It lists the
 * issues it builds, each with what it stacks on. "Approve all" calls
 * approveBuild (POST /api/queue) for each, in part order; a failed approval
 * shows its error and stops the rest. Either way it then calls `onApproved`
 * (which reads the queue again), and on success `onDone`. The queue starts
 * each part once nothing blocks or conflicts, a stacked one once the PR
 * below it is open.
 */
function BuildAllForm({ parts, jobs, queue, onApproved, onDone, onCancel }) {
  const [stacked, setStacked] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const plan = buildAllPlan(parts, jobs, queue, stacked);
  const context = {
    run: plan.some((e) => parts.find((p) => p.issue === e.issue)?.run),
  };
  const fields = workFields("build", context);
  const [values, setValues] = useState(() => initialValues(workFields("build", { run: true })));
  const locked = stacked ? { post: true } : {};
  const approveAll = async () => {
    const opts = { ...jobOpts("build", values, context), ...locked };
    setBusy(true);
    setError("");
    let ok = true;
    for (const { issue, stackOn } of plan) {
      try {
        await approveBuild(issue, { ...opts, ...(stackOn ? { stackOn } : {}) });
      } catch (e) {
        setError(`Could not approve #${issue}: ${e.message}`);
        ok = false;
        break;
      }
    }
    setBusy(false);
    onApproved?.();
    if (ok) onDone?.();
  };
  return (
    <form
      className="inline-form build-all"
      onSubmit={(e) => {
        e.preventDefault();
        approveAll();
      }}
    >
      <label className="check">
        <input type="checkbox" checked={stacked} onChange={(e) => setStacked(e.target.checked)} />
        <span>stacked: each part's PR builds on the one before it</span>
      </label>
      <OptionFields
        fields={fields}
        values={values}
        setValues={setValues}
        locked={locked}
        extra={{ force: values.post || stacked ? ", and close its PR" : "" }}
      />
      <ul className="build-all-plan">
        {plan.map(({ issue, stackOn }) => (
          <li key={issue}>
            #{issue}
            <span className="muted">{stackOn ? ` on #${stackOn}` : " on main"}</span>
          </li>
        ))}
      </ul>
      {error && <p className="error">{error}</p>}
      <div className="buttons">
        <button type="submit" className="primary" disabled={busy || !plan.length}>
          Approve all
        </button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/**
 * BuildAllForm in a modal over the Bundles board, opened from a bundle's row
 * header, as StepDialog is: Escape or Cancel closes it, as does approving.
 */
function BuildAllDialog({ bundle, jobs, queue, onApproved, onClose }) {
  const dialog = useRef(null);
  useEffect(() => {
    const d = dialog.current;
    if (d && !d.open) d.showModal();
  }, []);
  const close = () => dialog.current?.close();
  return (
    <dialog ref={dialog} className="step-dialog" onClose={onClose}>
      <h3>Build all of {bundleTitle(bundle)}</h3>
      <BuildAllForm
        parts={bundle.parts}
        jobs={jobs}
        queue={queue}
        onApproved={onApproved}
        onDone={close}
        onCancel={close}
      />
    </dialog>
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
 * The bundle's own actions, above its parts; none for an archived bundle. At
 * `idea`: "Draft…" (a `draft` job on the idea's file or issue number),
 * "Brainstorm…" for a local idea file (brainstormTarget; BrainstormForm, a
 * `brainstorm` job on the file, whose questions are answered in the answer
 * drawer; when it ends the view reloads its sources, as for any job, and the
 * idea shows the text the brainstorm wrote) and, for
 * an issue with no draft here, "Check" and "Build…" on its number, so an issue
 * written by hand from the Factory task template can be checked and built
 * without a draft. With a draft and an idea to draft from (a local idea or an
 * issue): Draft again's form once "Draft again…" is chosen from the view's "⋯"
 * (`action` "again"; the view holds `action`), the same options sent with
 * force, which overwrites the drafts. Starting a job leaves you where you are, even a draft that may
 * ask a question: the form closes, or stays open if the job could not start
 * (the error shows in the view), and the job is in the Jobs list at once.
 *
 * When more than one part can be built now (canBuildAll, from `jobs` and the
 * build queue `queue`), "Build all…" opens BuildAllForm (`action`
 * "buildAll"), which puts those parts on the build queue, stacked or as
 * separate PRs, then calls `onQueueChanged` and closes.
 *
 * `dirty` is whether the drafts have unsaved edits, for Draft again's warning;
 * `ideaDirty` whether the idea has, which Draft, Draft again and Brainstorm save first with
 * `saveIdea`, starting no job when that fails.
 */
function BundleActions({
  bundle,
  action,
  setAction,
  start,
  dirty,
  ideaDirty = false,
  saveIdea,
  jobs = [],
  queue = [],
  onQueueChanged,
}) {
  const idea = bundle.idea;
  const source =
    idea?.kind === "local" ? idea.path : idea?.kind === "issue" ? String(idea.number) : "";
  const issueIdea = bundle.stage === "idea" && idea?.kind === "issue";
  const canDraft = bundle.stage === "idea" && Boolean(source);
  const canDraftAgain = bundle.parts.some((p) => p.file) && Boolean(source);
  const ideaFile = brainstormTarget(bundle);
  const buildAll = canBuildAll(bundle.parts, jobs, queue);
  if (!canDraft && !canDraftAgain && !issueIdea && !buildAll) return null;
  const toggle = (name) => setAction(action === name ? null : name);
  return (
    <>
      {(canDraft || issueIdea || buildAll) && (
        <div className="buttons bundle-actions">
          {buildAll && (
            <button
              type="button"
              className={action === "buildAll" ? "active" : ""}
              onClick={() => toggle("buildAll")}
            >
              Build all…
            </button>
          )}
          {canDraft && (
            <button
              type="button"
              className={action === "draft" ? "primary active" : "primary"}
              onClick={() => toggle("draft")}
            >
              Draft…
            </button>
          )}
          {ideaFile && (
            <button
              type="button"
              className={action === "brainstorm" ? "active" : ""}
              onClick={() => toggle("brainstorm")}
            >
              Brainstorm…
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
      {action === "brainstorm" && ideaFile && (
        <BrainstormForm
          ideaDirty={ideaDirty}
          onStart={async (opts) => {
            if (ideaDirty && saveIdea && !(await saveIdea())) return;
            const job = await start({ command: "brainstorm", target: ideaFile, opts });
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
      {action === "buildAll" && buildAll && (
        <BuildAllForm
          parts={bundle.parts}
          jobs={jobs}
          queue={queue}
          onApproved={onQueueChanged}
          onDone={() => setAction(null)}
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
 * One part of an opened bundle, in a box that is always shown. Its head: the
 * title, and under it part n of m, its issue's number, its status
 * (partStatus: draft, posted, building, PR open…), what it waits on
 * (partWaitsOn: "waits on part 1 (#164)") and lint. Then its step (PartStep:
 * what to decide or do now, such as "PR #166 is ready: review it and merge it
 * on GitHub.", with its buttons), then its packet, the only part that folds,
 * headed by its file path and when the draft was last modified: its issue
 * with when it was opened and updated, its run (state, reasons, cost,
 * finished time) and PR with theirs, its tools (PartButtons), its images,
 * then its draft rendered as Markdown (Markdown.jsx, which makes no raw HTML)
 * across the view's width. The packet is open at first on a draft not posted
 * yet (the draft is what to look at then), on the review screen and with no
 * step; folded once posted. When the address names the part
 * (`openFromAddress`) its packet opens and the part scrolls into view; the
 * user opening or closing the packet calls `onOpenChange`, which names the
 * part in the address or drops it. Check, Revise and Post act on the file, so
 * they save unsaved edits first ("Save and check"). After each job waits or
 * ends (`version`) the draft is read again: an unedited editor takes the new
 * text, and an edited one says the file changed and offers to load it.
 * Build… shows at `posted` and `built` on a part with an issue.
 * A part whose build is on the build queue (`queued`, its GET /api/queue
 * entry; given only over the board) shows "Queued" and why it waits under its
 * head, with Unqueue (`onUnqueue`); the queue runs only while `zymase ui` runs.
 * An archived bundle's part shows its text read-only, with no actions. On the
 * review screen (`review`) it labels Check "Check against code",
 * has no Post of its own, and gives the screen its save through `onSaver`, so
 * the screen's Post saves unsaved edits first.
 * Each running or waiting job of the part (partJobs: a build, post or check
 * of it) has a pill (JobPill, "build · running") linking to the job's view:
 * beside the step's sentence, or in the head when there is no step (the
 * review screen, an archived bundle).
 * While a post that posts the part runs or waits (postingParts: every part
 * for a post of the whole split, only the named parts for a post with
 * `parts`), its Post buttons (Post…, Update issue…) are disabled
 * (`posting`, given to PartStep and PartButtons).
 */
function PartPanel({
  part,
  bundle,
  jobs = [],
  drafting = false,
  openIssues = new Set(),
  start,
  onDirty,
  onSaved,
  setError,
  version,
  review = false,
  onSaver,
  openFromAddress = false,
  onOpenChange,
  queued = null,
  onUnqueue,
}) {
  const [text, setText] = useState(null);
  const [saved, setSaved] = useState(null);
  const [onDisk, setOnDisk] = useState(null);
  const [action, setAction] = useState(null);
  const box = useRef(null);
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
  const status = partStatus(part, jobs, drafting);
  const waitsOn = partWaitsOn(part, bundle.parts, openIssues);
  const step = review ? null : partStep(part, bundle, jobs, drafting, waitsOn);
  const pills = partJobs(part, jobs).map((job) => <JobPill key={job.id} job={job} />);
  const posting = postingParts(bundle, jobs).has(part.part);
  // The packet (its file, history, tools and text) is open on a draft not
  // posted yet, where the draft is what to look at, and when the address
  // names the part; folded once it is posted, under the step.
  const [packetOpen, setPacketOpen] = useState(
    review || openFromAddress || part.issue == null || !step,
  );
  // What the page last knew of the packet, so the toggle the browser fires
  // for a packet rendered open, or opened from the address, is not taken as
  // the user opening it.
  const shownOpen = useRef(packetOpen);
  // The address names this part (on load, Back or Forward): open its packet and bring it into view.
  useEffect(() => {
    if (!openFromAddress) return;
    shownOpen.current = true;
    setPacketOpen(true);
    box.current?.scrollIntoView({ block: "start" });
  }, [openFromAddress]);

  return (
    <section ref={box} className="editor part-panel">
      <div className="part-head">
        <span className="part-line">
          <span className="part-title" title={part.path ?? undefined}>
            {part.title || part.file || `#${part.issue ?? ""} (no draft here)`}
          </span>
          <span className="part-facts small">
            {part.of > 1 && (
              <span className="muted">
                part {part.part} of {part.of}
              </span>
            )}
            {part.issue != null && <Issue part={part} brief />}
            <span className={`badge status-${status.label.split(" ")[0]}`}>{status.label}</span>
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
        />
      )}
      <details
        className="part-packet"
        open={packetOpen}
        onToggle={(e) => {
          // The browser fires toggle when the packet opens or closes, by a click or from code.
          const isOpen = e.currentTarget.open;
          setPacketOpen(isOpen);
          if (isOpen === shownOpen.current) return;
          shownOpen.current = isOpen;
          onOpenChange?.(isOpen);
        }}
      >
        <summary className="part-packet-head small">
          {step ? "Packet" : "Details"}
          {part.path && (
            <span className="muted">
              {" "}
              {part.path}
              {part.modifiedAt != null && ` · modified ${dateTime(part.modifiedAt)}`}
            </span>
          )}
        </summary>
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
            review={review}
            stepPosts={step?.kind === "post"}
            posting={posting}
          />
        )}
        {packetOpen && part.file && (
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
      </details>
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
 * The top of an open part: its step (bundle-view.mjs partStep), the one thing
 * to decide or do about it now, as a sentence with a detail line under it and
 * the step's buttons. An open PR: "Review PR #n ↗" (opens it on GitHub, where
 * it is merged) and "Build again…" for when it is wrong; a part to build or
 * build again: its buildLabel (Build… or "Build again…"); one whose build
 * waits on another to merge:
 * "Build anyway…"; a draft: Post…. Build… and Post… open their forms here.
 * Beside the sentence, `pills`: a JobPill for each running or waiting job of
 * the part (partJobs), such as "Building now." then "build · running", each
 * linking to the job's view. While a post that posts the part runs or waits
 * (`posting`: every part for a post of the whole split, only the named parts
 * for a post with `parts`), Post… is disabled and its form not shown, and
 * the step says "Posting now.".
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
 * A part's packet tools, under its step (PartStep), which holds Build… and
 * Post…: Edit, Save, Check and Revise on its draft, then, on a posted draft,
 * "Update issue…", which posts the draft to its issue again. With no step
 * (the review screen, an archived bundle) Build… comes first here, when the
 * part can be built (`canBuild`). While a post that posts the part runs or
 * waits (`posting`: every part for a post of the whole split, only the named
 * parts for a post with `parts`), Post… and "Update issue…" are disabled and
 * the post form is not shown.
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
  stepPosts,
  posting = false,
}) {
  const check = review ? "Check against code" : "Check";
  const canPost = part.file && !review;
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
 * images were refused, and then the form stays open, says why and starts no
 * draft. A draft that does not start is said through `onDraftError`, as the
 * idea is written. Cmd-Enter or Ctrl-Enter adds; Escape (or the dialog's own
 * cancel) and Cancel cancel (`onCancel`). It is opened with showModal() at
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

/**
 * The keys of the board's rows collapsed last in this tab (sessionStorage);
 * none at first, so rows start expanded.
 */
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
 * server's copy of GitHub changes (the issues and PRs come from that copy;
 * GET /api/prs for the PRs). `refresh` ("Refresh from GitHub") asks the server
 * to read GitHub again. Also the job view's, to name a job's bundle and part,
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

  const refresh = () =>
    refreshGithub()
      .then(load)
      .catch((e) => setError(e.message));

  return { sources, error, setError, load, refresh };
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
 * Drafting, Ready to Build, Building, Ready to Merge), a top row
 * of the ideas, drafts and one-part bundles, and a row per bundle of two or
 * more parts once one is posted; a draft not posted yet sits in Ready to
 * Build with Post as its step, and Build once it has an issue; merged bundles are on the Merged screen
 * instead, linked from the header. Clicking a card, or a row's Open, opens its
 * bundle's view in a modal over the board (BundleModal), at `#/bundles/<id>`
 * (`openBundle`), so the modal has a link of its own and Back closes it; the open
 * bundle's cards are highlighted. A part's card opens its part too
 * (`#/bundles/<id>/part/<n>`, `openPart`), and opening or closing a part in
 * the modal calls `onOpenPart`. Dragging an idea to Drafting or a posted part from Ready to Build to
 * Building, within its own
 * row, opens that step's confirm dialog (any other drop snaps back);
 * jobs start through `onStart`. The dialog's Approve puts a Ready to Build
 * part's build on the build queue (useQueue, GET /api/queue) instead: the
 * part stays in Ready to Build marked Queued, with why it waits, until the
 * server starts its build, and its part in the bundle modal has Unqueue. The
 * queue runs only while `zymase ui` runs. A bundle's row header has "Build
 * all…" when more than one of its parts can be built now: BuildAllDialog
 * queues them all, stacked or as separate PRs. "+ New idea" opens its form in a modal over
 * the board; the idea it adds shows on the board, which stays open.
 * A waiting job's "Answer n questions" (on its card), and the header's "n waiting on you" (the job that has waited longest),
 * open the answer drawer over the board; `onJobsChanged` refreshes the job
 * list once it has answered or stopped a job. The header has "Bundles", "n
 * waiting on you" (when any job waits), "+ New idea", "Refresh from GitHub",
 * and links to the Merged, Archived and Log screens.
 */
export function Work({
  jobsVersion,
  jobs,
  onStart,
  onJobsChanged,
  openBundle,
  openPart,
  onOpenPart,
  onBundleTitle,
}) {
  const data = useSources(jobsVersion);
  const { sources, error, setError, load, refresh } = data;
  const { queue, load: loadQueue } = useQueue(sources);
  // Whether the "+ New idea" form is open, and why a new idea's draft did not start.
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState("");
  const [collapsed, setCollapsed] = useState(savedCollapsed);
  useEffect(() => {
    window.sessionStorage.setItem(COLLAPSED_KEY, JSON.stringify(collapsed));
  }, [collapsed]);
  // The key of the card being dragged, and of the card dropped whose step's dialog is open.
  const [dragged, setDragged] = useState(null);
  const [dropped, setDropped] = useState(null);
  // The id of the job whose questions the answer drawer shows.
  const [answering, setAnswering] = useState(null);
  // The key of the row whose "Build all…" dialog is open.
  const [buildingAll, setBuildingAll] = useState(null);

  const all = sources ? bundles(sources) : [];
  const open = Object.keys(sources?.ideas.issueTimes ?? {}).map(Number);
  const { top, rows } = board(all, jobs ?? [], open, queue);
  const waiting = waitingCount(jobs ?? []);
  const cards = [top, ...rows.map((r) => r.cells)].flatMap((cells) =>
    COLUMNS.flatMap((c) => cells[c].cards),
  );
  // The open bundle's key, whatever names it in the address (ID, key or issue).
  const selected = openBundle ? (findBundle(all, openBundle)?.key ?? null) : null;
  const droppedCard = cards.find((c) => c.key === dropped) ?? null;
  const drag = { dragged, onDrag: setDragged, onDrop: setDropped };
  const toggleRow = (key) =>
    setCollapsed(
      collapsed.includes(key) ? collapsed.filter((k) => k !== key) : [...collapsed, key],
    );
  const select = (card) => {
    const open = card.bundle.id ?? card.bundle.key;
    window.location.hash = routeHash({ screen: "bundles", open, part: card.part?.part });
  };
  const closeModal = () => {
    window.location.hash = routeHash({ screen: "bundles" });
  };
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
          <a className="button" href={routeHash({ screen: "log" })}>
            Log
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
                {/* A row's header: a toggle that collapses it, the bundle's title, "n
                    parts · n merged · $cost" (rowSummary), "waiting on you" while any
                    job of its bundle waits, a pill (JobPill) for each running or
                    waiting draft or revise of the bundle (row.jobs, which no card of
                    the row holds), "Build all…" when more than one of its parts
                    can be built now (canBuildAll, with the board's jobs and build
                    queue), which opens BuildAllDialog and reads the queue again
                    once it approves, and Open (the bundle's view). */}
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
                  {liveJobs(row.jobs).map((job) => (
                    <JobPill key={job.id} job={job} />
                  ))}
                  {!row.bundle.archived &&
                    row.bundle.stage !== "archived" &&
                    canBuildAll(row.bundle.parts, jobs ?? [], queue) && (
                      <button
                        type="button"
                        className="small"
                        onClick={() => setBuildingAll(row.key)}
                      >
                        Build all…
                      </button>
                    )}
                  <a
                    className="small"
                    href={routeHash({ screen: "bundles", open: row.bundle.id ?? row.key })}
                  >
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
          openPart={openPart}
          onOpenPart={onOpenPart}
          queue={queue}
          onQueueChanged={loadQueue}
        />
      )}
      {droppedCard && (
        <StepDialog
          key={`step:${droppedCard.key}`}
          card={droppedCard}
          cards={cards}
          jobs={jobs ?? []}
          onStart={onStart}
          onApproved={loadQueue}
          onClose={() => setDropped(null)}
        />
      )}
      {buildingAll && rows.some((r) => r.key === buildingAll) && (
        <BuildAllDialog
          key={`build-all:${buildingAll}`}
          bundle={rows.find((r) => r.key === buildingAll).bundle}
          jobs={jobs ?? []}
          queue={queue}
          onApproved={loadQueue}
          onClose={() => setBuildingAll(null)}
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
 * drop is refused and the browser snaps the card back. While a card is
 * dragged only the cell it may be dropped on is highlighted. A drop calls
 * `onDrop` with the card's key, which opens the step's confirm dialog, and
 * moves nothing: the card's column follows from the board's data, so it
 * moves with the board's next reload once the job starts. Dragging is by
 * mouse only; the bundle modal's actions are the keyboard path. A card is
 * `selected` (highlighted) while its bundle's modal is open; clicking one
 * calls `onSelect` with the card.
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
              selected={selected === card.bundle.key}
              onSelect={() => onSelect(card)}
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

/**
 * A card: its title, "· n parts" for a split with nothing posted, and #n once
 * posted; an amber border while a job waits, and "blocked by #n" with a
 * dashed border, greyed, while blocked; "Queued" and why it waits (queuedText)
 * while its build is approved on the build queue. Draggable: `onDrag` gets its key when a drag starts and
 * null when it ends. A card with a running or waiting job (liveJobs) has a
 * pill for each (JobPill) beside it, not inside: the card is a button, so a
 * pill's click opens the job's view and neither selects nor drags the card.
 * A card with a waiting job also has "Answer n questions" beside it, which
 * calls `onAnswer` with the job's id, opening the answer drawer rather than
 * selecting the card.
 */
function BoardCard({ card, selected, onSelect, onAnswer, onDrag }) {
  const waiting = card.jobs.find((j) => j.state === "waiting");
  const live = liveJobs(card.jobs);
  const parts = splitParts(card);
  const classes = [
    "card",
    card.waiting && "waiting",
    card.blockedBy.length > 0 && "blocked",
    card.queued && "queued",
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
      {card.queued && <span className="small queued-note">{queuedText(card.queued)}</span>}
    </button>
  );
  if (!waiting && live.length === 0) return button;
  return (
    <div className="card-wrap">
      {button}
      {live.length > 0 && (
        <div className="job-pills">
          {live.map((job) => (
            <JobPill key={job.id} job={job} />
          ))}
        </div>
      )}
      {waiting && (
        <button type="button" className="card-answer small" onClick={() => onAnswer(waiting.id)}>
          {answerLabel(waiting)}
        </button>
      )}
    </div>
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
 * step has a budget, and its options as the bundle view's forms offer them
 * (build's force only after an earlier run or when one left a worktree or
 * branch; a part's post posts that part alone, so it has no "post every part
 * of a split without asking"), with Start and "Cancel, put it back". A
 * refused build says why and offers "Build #n instead" in place of Start.
 * A build with an Approve step (the plan's `queue`: a part in Ready to Build
 * with an issue, blocked or not) has Approve beside Start ("Approve, and build once #n is
 * merged" beside "Build #n instead" when refused), which puts the build, with
 * the options the form holds, on the build queue (POST /api/queue), calls
 * `onApproved` and closes; zymase starts it once nothing blocks or conflicts
 * with it, while `zymase ui` runs.
 */
function StepBody({ plan, onStart, onApproved, onCancel, onInstead }) {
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
 * open from a drop on the board. A drop moves nothing: "Cancel, put it back"
 * leaves the card where it was, and a blocked part dropped on Building gets
 * the refusal and stays in Ready to Build. A Ready to Build part's build has
 * Approve too (a draft there with no issue has Post instead, and no Approve), which queues it (StepBody) and calls `onApproved`.
 */
function StepDialog({ card, jobs, cards = [], onStart, onApproved, onClose }) {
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
 * The review screen of a finished split with nothing posted (review.mjs's
 * `reviewing`), shown in the bundle's view in place of its parts. Its heading
 * says "Draft ready · n parts", with the draft's time and cost ("took 4m ·
 * $1.20", draftSummary) when its record has them, and it says nothing is on
 * GitHub yet. The parts are on the left, each with a checkbox (ticked at
 * first) and its Scope's size and first paths (partNote); clicking one shows
 * its draft on the right, with its actions but no "Post…". "Post n issues"
 * saves unsaved edits, starts one `post` job (postSpec: yes, and `parts`
 * unless every part is ticked) and goes to the board; a ticked part blocked by
 * a part that stays a draft is warned about (blockedWarnings) but still
 * posted. "Keep as draft" goes to the board without posting. Unticked parts
 * stay drafts, posted later from their own cards in the bundle's row.
 * `jobs`, the job list, gives each part the pills of its running or waiting
 * jobs (PartPanel). "Post n issues" is disabled while a post that posts any
 * ticked part runs or waits (postingParts: every part for a post of the
 * whole split, only the named parts for a post with `parts`).
 */
function Review({ bundle, jobs = [], start, onDirty, onSaved, setError, version }) {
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
  const posting = postingParts(bundle, jobs);
  const tickedPosting = parts.some((p) => ticked.has(p.part) && posting.has(p.part));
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
        Ready to Build.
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
                jobs={jobs}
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
          <button
            type="button"
            className="primary"
            disabled={chosen === 0 || busy || tickedPosting}
            title={tickedPosting ? "Being posted now" : undefined}
            onClick={post}
          >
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
 * (stageCounts), each with how many of its parts are there; the stages with
 * any are highlighted.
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
 * - its title and stage, with "⋯" (MoreMenu: Refresh from GitHub, Draft
 *   again… when it has a draft and an idea to draft from, and Archive (not
 *   planned)… when it can be archived) and, given `onClose` (in BundleModal),
 *   Close; on its own page a link back to Bundles above;
 * - one small line: `created <date time>`, `updated <date time>` (each left
 *   out when not known) and its bundle ID shortened, which copies the ID;
 * - its summary (bundleSummary): how many parts, their issues, their
 *   statuses and the next step, such as "2 parts · #164, #165 · both posted ·
 *   next: Build #164", then a pill (JobPill, "draft · running") for each
 *   running or waiting job of the bundle that names none of its parts
 *   (bundleJobs: a draft or revise, or a post of the split), linking to the
 *   job's view; a part's own jobs have their pills on the part (PartPanel);
 * - the stage strip (StageStrip);
 * - Unarchive with when it was archived (an archived bundle), or the archive
 *   confirm once chosen from "⋯", and the bundle's actions (BundleActions:
 *   Draft…, a local idea's Brainstorm…, an issue's Check and Build…, Draft again's form once chosen
 *   from "⋯", and "Build all…" when more than one part can be built now,
 *   which queues them all, stacked or as separate PRs, then calls
 *   `onQueueChanged`);
 * - each part (PartPanel), or the review screen of a split with nothing
 *   posted (Review);
 * - its idea, in a box closed at first once the bundle has parts: a local
 *   idea's file and text rendered as Markdown, with Edit… and its images, or
 *   an issue's title and link.
 *
 * An archived bundle's idea is read-only, with no "Edit…", and it has no
 * actions. `openPart` is the part open from the address (#/…/part/<n>), which
 * opens and scrolls into view; opening or closing a part calls `onOpenPart`
 * with its number, or null, to put it in the address. `onTitle` is called
 * with the bundle's title once it is loaded (the key if no bundle has it),
 * for the page title. `queue` is the build queue (GET /api/queue), given only
 * in BundleModal, over the board: a queued part shows Queued, with why it
 * waits, and Unqueue (DELETE /api/queue/:issue, then `onQueueChanged`).
 */
function BundleBody({
  bundleKey,
  onStart,
  onTitle,
  jobsVersion,
  onClose,
  data,
  jobs = [],
  openPart = null,
  onOpenPart,
  queue = [],
  onQueueChanged,
}) {
  const { sources, error, setError, load, refresh } = data;
  // The bundle's parts with unsaved edits, for Draft again's warning.
  const [dirtyParts, setDirtyParts] = useState(() => new Set());
  // The bundle action open ("draft", "again", "brainstorm", "build" or "buildAll"), and whether the archive confirm is.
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
  const onPartOpen = (n, isOpen) => {
    if (isOpen) onOpenPart?.(n);
    else if (openPart === n) onOpenPart?.(null);
  };
  const local = current?.idea?.kind === "local" ? current.idea : null;

  return (
    <section className="bundle-view">
      {back && <p>{back}</p>}
      <div className="heading">
        <h2>
          {title}
          {current && <span className="muted"> · {current.stage}</span>}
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
      {current && (
        <p className="bundle-summary">
          {bundleSummary(current, own, jobs, open).join(" · ")}
          {bundleJobs(own, current.parts).map((job) => (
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
              jobs={jobs}
              queue={queue}
              onQueueChanged={onQueueChanged}
            />
          )}
          {reviewing(current) ? (
            <Review
              key={`review:${current.key}`}
              bundle={current}
              jobs={jobs}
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
                jobs={jobs}
                drafting={drafting}
                openIssues={open}
                start={start}
                onDirty={markDirty}
                onSaved={load}
                setError={setError}
                version={jobsVersion}
                openFromAddress={openPart === part.part}
                onOpenChange={(isOpen) => onPartOpen(part.part, isOpen)}
                queued={
                  part.issue != null ? (queue.find((e) => e.issue === part.issue) ?? null) : null
                }
                onUnqueue={() =>
                  unqueueBuild(part.issue)
                    .then(() => onQueueChanged?.())
                    .catch((e) => setError(e.message))
                }
              />
            ))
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
 * (`onQueueChanged` reads the queue again after an Unqueue).
 */
function BundleModal({
  bundleKey,
  onStart,
  onTitle,
  jobsVersion,
  onClose,
  data,
  jobs,
  openPart,
  onOpenPart,
  queue,
  onQueueChanged,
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
        openPart={openPart}
        onOpenPart={onOpenPart}
        queue={queue}
        onQueueChanged={onQueueChanged}
      />
    </dialog>
  );
}
