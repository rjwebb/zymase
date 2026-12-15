// @ts-check
/**
 * The bundles for the Bundles screen. A bundle is an idea with at most one
 * packet (made by `draft` or by a later `revise`; a draft that writes several
 * packets makes a bundle of each), the issue it is posted as, its build run
 * and its PR. A bundle with an ID (a UUID, from its record in
 * .factory/bundles/) is keyed by that ID and holds every artifact its record
 * lists or whose stamp names it; artifacts from before bundle IDs are keyed by
 * their draft key (the draft's file name without `.md`). Built from what GET /api/bundles,
 * GET /api/ideas, GET /api/packets, GET /api/runs and GET /api/prs return.
 * Pure, so it is tested without a DOM.
 */
import { jobOpts, workFields } from "./options.mjs";
import { reviseTarget } from "./targets.mjs";

/**
 * A run as GET /api/runs returns it.
 * @typedef {{
 *   dir: string,
 *   finishedAt: number,
 *   issue: { number: number, title: string, url: string } | null,
 *   state: string,
 *   reasons: string[],
 *   cost: number,
 *   branch: string | null,
 *   commits?: string[],
 *   bundle?: string | null,
 * }} Run
 */

/**
 * GET /api/ideas's response.
 * @typedef {{
 *   local: { file: string, path: string, title: string, text: string, stage: string, issue?: number, bundle?: string | null, images?: number, modifiedAt?: number }[],
 *   issues: { number: number, title: string, url: string, createdAt?: string, updatedAt?: string }[],
 *   issueTimes?: Record<string, GithubTimes>,
 *   issuesError?: string,
 * }} Ideas
 */

/**
 * When GitHub says an issue or PR was opened and last updated (ISO 8601).
 * @typedef {{ createdAt?: string | null, updatedAt?: string | null }} GithubTimes
 */

/**
 * A draft as GET /api/packets returns it, with its bundle ID (or null), its
 * file's modified time (ms), the issues its Blocked by names and the drafts
 * it names as `#draft-<key>`.
 * @typedef {import("./targets.mjs").Packet & { bundle?: string | null, images?: number, modifiedAt?: number,
 *   blockedBy?: number[] }} DraftPacket
 */

/**
 * A bundle's record as GET /api/bundles returns it (lib/bundle.mjs).
 * @typedef {{
 *   id: string,
 *   created?: string,
 *   idea: { file: string } | { issue: number } | { description: string } | null,
 *   packets: string[],
 *   issues: number[],
 *   logs?: string[],
 *   images?: string[],
 *   runs: string[],
 *   branches: string[],
 *   worktrees?: string[],
 *   prs: number[],
 *   archived?: string | null,
 *   draft?: BundleDraft | null,
 * }} BundleRecord
 */

/**
 * What drafting a bundle took, from its record: `cost` in US dollars and `ms`
 * in milliseconds, over its latest draft and every revise since.
 * @typedef {{ cost: number, ms: number }} BundleDraft
 */

/**
 * A pull request as GET /api/prs returns it.
 * @typedef {{ number: number, title: string, url: string, state: string, headRefName: string,
 *   createdAt?: string, updatedAt?: string }} Pr
 */

/**
 * A bundle's idea: a local idea file (with the count of its images and its
 * modified time in ms, or null), or the GitHub issue the draft came from
 * (with when GitHub says it was opened and last updated, or null when the
 * issue is not an open one in the GitHub copy).
 * @typedef {{ kind: "local", file: string, path: string, title: string, text: string, images: number,
 *     modifiedAt: number | null }
 *   | { kind: "issue", number: number, title: string | null, url: string | null,
 *     createdAt: string | null, updatedAt: string | null }} Idea
 */

/**
 * A packet's latest run, with the link to its branch's PRs.
 * @typedef {{ dir: string, finishedAt: number, state: string, reasons: string[], cost: number,
 *   branch: string | null, prs: string | null }} PartRun
 */

/**
 * A bundle's packet (file and path are null for a run with no draft here).
 * `modifiedAt` is its draft's modified time (ms), or null. `issueCreatedAt`
 * and `issueUpdatedAt` are when GitHub says its issue was opened and last
 * updated, and its PR's `createdAt` and `updatedAt` the same for the PR
 * (ISO 8601); each is null when not known (a closed issue is not in the
 * GitHub copy). `blockedBy` is the issues its draft's Blocked by names, open
 * or not ([] with no draft or none named), `blockedByDrafts` the keys of the
 * drafts it names as `#draft-<key>` (sibling drafts not posted when it was
 * written) and `scope` the paths its Scope names (each [] with no draft).
 * @typedef {{
 *   file: string | null,
 *   path: string | null,
 *   title: string,
 *   issue: number | null,
 *   issueUrl: string | null,
 *   issueCreatedAt: string | null,
 *   issueUpdatedAt: string | null,
 *   lint: { missing: string[], warnings: string[] } | null,
 *   run: PartRun | null,
 *   pr: { number: number, url: string, state: string, createdAt: string | null,
 *     updatedAt: string | null } | null,
 *   images: number,
 *   modifiedAt: number | null,
 *   blockedBy: number[],
 *   blockedByDrafts: string[],
 *   scope: string[],
 * }} Part
 */

/**
 * A bundle's stage. `archived` (its record's `archived` is set) overrides
 * the stage its packet gives it. `parts` is its packet as a list of zero
 * (an idea not drafted yet) or one. A bundle's `archived` is the time its record
 * was archived, or null. `draft` is its record's `draft`, or null when the
 * record has none. `created` is its record's `created` (ms), or else
 * the oldest of its files' times; `updated` is the latest of them (see
 * fileTimes) and of its issues' and PRs' updates on GitHub (see
 * githubTimes); each is null when no time is known.
 * @typedef {"idea" | "draft" | "posted" | "built" | "merged" | "archived"} Stage
 * @typedef {{ key: string, id: string | null, idea: Idea | null, parts: Part[], stage: Stage,
 *   archived: string | null, draft: BundleDraft | null, created: number | null,
 *   updated: number | null }} Bundle
 */

/**
 * The latest of `times`, leaving out the unknown ones; null when none is known.
 * @param {(number | null | undefined)[]} times
 * @returns {number | null}
 */
const latest = (times) => {
  const known = /** @type {number[]} */ (times.filter((t) => typeof t === "number"));
  return known.length ? Math.max(...known) : null;
};

/**
 * The oldest of `times`, leaving out the unknown ones; null when none is known.
 * @param {(number | null | undefined)[]} times
 * @returns {number | null}
 */
const oldest = (times) => {
  const known = /** @type {number[]} */ (times.filter((t) => typeof t === "number"));
  return known.length ? Math.min(...known) : null;
};

/**
 * The times of a bundle's local files: its idea's and its drafts' modified
 * times and its runs' finished times.
 * @param {Pick<Bundle, "idea" | "parts">} bundle
 * @returns {(number | null)[]}
 */
const fileTimes = (bundle) => [
  bundle.idea?.kind === "local" ? bundle.idea.modifiedAt : null,
  ...bundle.parts.flatMap((p) => [p.modifiedAt, p.run?.finishedAt ?? null]),
];

/**
 * An ISO 8601 time in ms, or null when it is not given or cannot be read.
 * @param {string | null | undefined} iso
 * @returns {number | null}
 */
const ms = (iso) => {
  const t = iso ? Date.parse(iso) : Number.NaN;
  return Number.isNaN(t) ? null : t;
};

/**
 * The times a bundle's issues and PRs were last updated on GitHub (ms): its
 * idea's issue's, its parts' issues' and its parts' PRs'.
 * @param {Pick<Bundle, "idea" | "parts">} bundle
 * @returns {(number | null)[]}
 */
const githubTimes = (bundle) => [
  bundle.idea?.kind === "issue" ? ms(bundle.idea.updatedAt) : null,
  ...bundle.parts.flatMap((p) => [ms(p.issueUpdatedAt), ms(p.pr?.updatedAt)]),
];

/**
 * The issue a draft of a GitHub issue (`<n>.md` or `<n>-<m>.md`) belongs to,
 * whose images come from the issue, so it takes no uploads (as
 * localImagesAllowed in lib/packet.mjs): `zymase draft <issue> --force`
 * downloads them again. Its images show with no Remove or "Add images", and a
 * line saying they come from the issue. Null for any other draft.
 * @param {string} file
 * @returns {number | null}
 */
export function imagesFromIssue(file) {
  const m = /^(\d+)(-\d+)?\.md$/.exec(file);
  return m ? Number(m[1]) : null;
}

/**
 * The submit label of the bundle's Draft form: "Draft…" or "Draft again…"
 * (`again`) act on the idea's file, so while the idea has unsaved edits
 * (`ideaDirty`) they save them first, and say so.
 * @param {{ again: boolean, ideaDirty: boolean }} state
 */
export function draftLabel({ again, ideaDirty }) {
  if (ideaDirty) return "Save and draft";
  return again ? "Overwrite and draft again" : "Draft";
}

/**
 * The idea file a bundle's "Brainstorm…" brainstorms (its local idea's path,
 * `.factory/ideas/<key>.md`), or null when it offers none: only a bundle at
 * the idea stage whose idea is a local file, not an issue idea.
 * @param {Pick<Bundle, "stage" | "idea">} bundle
 * @returns {string | null}
 */
export function brainstormTarget(bundle) {
  if (bundle.stage !== "idea" || bundle.idea?.kind !== "local") return null;
  return bundle.idea.path;
}

/**
 * The Brainstorm form's fields: draft's and revise's model, effort and budget
 * (per round), under "Options" (workFields in options.mjs). Its questions are
 * always asked in the answer drawer, so it has no "ask" field, and it posts
 * nothing, so it has no "post" field.
 * @returns {import("./options.mjs").Field[]}
 */
export const brainstormFields = () =>
  workFields("revise").filter((f) => f.name !== "ask" && f.name !== "post");

/**
 * The `opts` of a `brainstorm` job for the Brainstorm form's values, as
 * jobOpts gives them (an empty model or effort left out).
 * @param {Record<string, string | boolean>} values
 */
export function brainstormOpts(values) {
  const { ask: _ask, post: _post, ...opts } = jobOpts("revise", values);
  return opts;
}

/**
 * The submit label of the bundle's Brainstorm form: "Brainstorm", or "Save
 * and brainstorm" while the idea has unsaved edits, which it saves first.
 * @param {{ ideaDirty: boolean }} state
 */
export const brainstormLabel = ({ ideaDirty }) =>
  ideaDirty ? "Save and brainstorm" : "Brainstorm";

/**
 * The pull requests from a run's branch, on GitHub: a search for `is:pr head:<branch>`.
 * @param {Pick<Run, "issue" | "branch">} run
 * @returns {string | null}
 */
export const prsUrl = (run) =>
  run.issue?.url && run.branch
    ? `${run.issue.url.replace(/\/issues\/\d+$/, "/pulls")}?q=${encodeURIComponent(`is:pr head:${run.branch}`)}`
    : null;

/** @param {Run} run @returns {PartRun} */
const partRun = (run) => ({
  dir: run.dir,
  finishedAt: run.finishedAt,
  state: run.state,
  reasons: run.reasons ?? [],
  cost: run.cost ?? 0,
  branch: run.branch ?? null,
  prs: prsUrl(run),
});

/**
 * A bundle's stage: idea with no packet, merged once its packet's PR is
 * merged, built once it has a run, draft while its draft file has no issue,
 * else posted (posted, with no run). `archived` overrides it, in bundles().
 * If gh fails to list the PRs, the server keeps
 * the ones it last listed, so a bundle stays `merged` (none is, if none were
 * ever listed).
 * @param {Part[]} parts
 * @returns {Stage}
 */
const stageOf = (parts) => {
  if (!parts.length) return "idea";
  if (parts.every((p) => p.pr?.state === "MERGED")) return "merged";
  if (parts.some((p) => p.run)) return "built";
  if (parts.some((p) => p.file && !p.issue)) return "draft";
  return "posted";
};

/** The last part of a path as a record holds it (`.factory/runs/<dir>` gives `<dir>`). */
const baseName = (/** @type {string} */ p) => p.replace(/\/+$/, "").split("/").pop() ?? p;

/**
 * The bundles, each with at most one packet. A draft, run or local idea whose
 * stamp names a bundle ID, or that the ID's record lists, belongs to that
 * bundle, keyed by the ID; so does the newest run of its draft's issue. Each
 * draft file is a bundle of its own: one with no ID is keyed by its own draft
 * key (its file name without `.md`, so `12-2.md` is `12-2`), with its idea
 * and its issue's newest run, and so is a second draft whose stamp names an ID
 * that already has one (from a record written before each packet had a bundle
 * of its own). Then each local idea and each open GitHub issue with no draft;
 * then each run whose issue has no draft, keyed by the issue (or, a run whose
 * record names an ID that already has a packet, likewise); then each run with
 * no issue, keyed by its directory. A draft's idea is the local idea
 * `.factory/ideas/<key>.md` it was drafted from or, for `<n>.md`, issue #n
 * (ideaOf). A record with nothing else here is a bundle of its own, unless it
 * was made for an issue that another bundle's draft was posted as (a
 * duplicate, left out). Bundle IDs are not read from GitHub. If gh fails to
 * list the issues, the error shows (SourceErrors in Work.jsx) and the rest is
 * still listed.
 *
 * A packet's PR is the newest PR from its run's branch; else, in a bundle
 * with an ID, one its record lists by number or branch, or from a
 * `factory/<n>-<id8>-` branch, its issue's first, else any; else the newest
 * from a `factory/<issue>-` branch, so a PR from a run in another checkout
 * still shows. A packet with a run and no PR found keeps a link to a search
 * for the run branch's PRs (prsUrl).
 * @param {{ ideas: Ideas, packets: DraftPacket[], runs: Run[], prs?: Pr[], records?: BundleRecord[] }} sources
 * @returns {Bundle[]}
 */
export function bundles({ ideas, packets, runs, prs = [], records = [] }) {
  const local = ideas?.local ?? [];
  const issues = ideas?.issues ?? [];
  // The repository's issue URL prefix, from any issue URL we have, to link an issue by number.
  const anyUrl = [...issues.map((i) => i.url), ...runs.map((r) => r.issue?.url)].find(Boolean);
  const issuesUrl = anyUrl ? anyUrl.replace(/\/\d+$/, "") : null;

  /** @type {Map<string, BundleRecord>} */
  const recordOf = new Map(records.map((r) => [r.id.toLowerCase(), r]));
  /** The bundle ID each artifact a record lists belongs to. */
  /** @type {Map<string, string>} */
  const listedPacket = new Map();
  /** @type {Map<string, string>} */
  const listedRun = new Map();
  /** @type {Map<number, string>} */
  const listedIssue = new Map();
  for (const [id, r] of recordOf) {
    for (const p of r.packets ?? []) listedPacket.set(baseName(p), id);
    for (const d of r.runs ?? []) listedRun.set(baseName(d), id);
    for (const n of r.issues ?? []) listedIssue.set(n, id);
    if (r.idea && "issue" in r.idea) listedIssue.set(r.idea.issue, id);
  }
  /** @param {string | null | undefined} id */
  const norm = (id) => (id ? id.toLowerCase() : null);

  /** The newest run of each issue (runs come newest first). */
  /** @type {Map<number, Run>} */
  const newest = new Map();
  for (const run of runs) {
    const n = run.issue?.number;
    if (n != null && !newest.has(n)) newest.set(n, run);
  }

  /**
   * When GitHub says issue `n` was opened and last updated: from issueTimes,
   * else the issue list; null each when it is not an open issue in the copy.
   * @param {number | null} n
   * @returns {{ createdAt: string | null, updatedAt: string | null }}
   */
  const issueTimes = (n) => {
    const t = n ? (ideas?.issueTimes?.[n] ?? issues.find((i) => i.number === n)) : undefined;
    return { createdAt: t?.createdAt ?? null, updatedAt: t?.updatedAt ?? null };
  };
  /** @param {number | null} n */
  const partIssueTimes = (n) => {
    const { createdAt, updatedAt } = issueTimes(n);
    return { issueCreatedAt: createdAt, issueUpdatedAt: updatedAt };
  };

  /** @param {number | null} n */
  const issueUrl = (n) =>
    n ? (newest.get(n)?.issue?.url ?? (issuesUrl ? `${issuesUrl}/${n}` : null)) : null;

  /** @param {(typeof local)[number]} idea @returns {Idea} */
  const localIdea = (idea) => ({
    kind: "local",
    file: idea.file,
    path: idea.path,
    title: idea.title,
    text: idea.text,
    images: idea.images ?? 0,
    modifiedAt: idea.modifiedAt ?? null,
  });

  /** @param {number} number @returns {Idea} */
  const issueIdea = (number) => {
    const issue = issues.find((i) => i.number === number);
    const run = newest.get(number);
    return {
      kind: "issue",
      number,
      title: issue?.title ?? run?.issue?.title ?? null,
      url: issue?.url ?? issueUrl(number),
      ...issueTimes(number),
    };
  };

  /** @param {string} key @returns {Idea | null} */
  const ideaOf = (key) => {
    const idea = local.find((i) => i.file.replace(/\.md$/, "") === key);
    if (idea) return localIdea(idea);
    if (!/^\d+$/.test(key)) return null;
    return issueIdea(Number(key));
  };

  /** The bundle ID of each local idea that has one, by its file's key. */
  /** @type {Map<string, string>} */
  const ideaBundle = new Map();
  for (const idea of local) {
    const id = norm(idea.bundle);
    if (id) ideaBundle.set(idea.file.replace(/\.md$/, ""), id);
  }

  /** Each part's run, for finding its PR once the bundles are made. */
  /** @type {Map<Part, Run | undefined>} */
  const runOf = new Map();
  /** @type {Map<string, Bundle>} */
  const byKey = new Map();
  /** @param {string} key @param {string | null} id */
  const bundleAt = (key, id) => {
    let bundle = byKey.get(key);
    if (!bundle) {
      bundle = {
        key,
        id,
        idea: null,
        parts: [],
        stage: "idea",
        archived: null,
        draft: null,
        created: null,
        updated: null,
      };
      byKey.set(key, bundle);
    }
    return bundle;
  };

  /** The bundle (key and ID) of each issue a draft is posted as. */
  /** @type {Map<number, Bundle>} */
  const posted = new Map();
  for (const p of packets) {
    const key = reviseTarget(p.file);
    const named =
      norm(p.bundle) ??
      listedPacket.get(p.file) ??
      (p.issue ? (listedIssue.get(p.issue) ?? null) : null) ??
      ideaBundle.get(key) ??
      null;
    // An ID that already has a packet (an old record of several) leaves this one its own key.
    const id = named && !byKey.get(named)?.parts.length ? named : null;
    const run = p.issue ? newest.get(p.issue) : undefined;
    /** @type {Part} */
    const part = {
      file: p.file,
      path: p.path,
      title: p.title,
      issue: p.issue,
      issueUrl: issueUrl(p.issue),
      ...partIssueTimes(p.issue),
      lint: { missing: p.missing ?? [], warnings: p.warnings ?? [] },
      run: run ? partRun(run) : null,
      pr: null,
      images: p.images ?? 0,
      modifiedAt: p.modifiedAt ?? null,
      blockedBy: p.blockedBy ?? [],
      blockedByDrafts: p.blockedByDrafts ?? [],
      scope: p.scope ?? [],
    };
    runOf.set(part, run);
    const bundle = bundleAt(id ?? key, id);
    bundle.parts = [part];
    bundle.idea = ideaOf(key);
    if (p.issue && !posted.has(p.issue)) posted.set(p.issue, bundle);
  }

  for (const idea of local) {
    const key = idea.file.replace(/\.md$/, "");
    const id = ideaBundle.get(key) ?? null;
    if (id) bundleAt(id, id).idea = localIdea(idea);
    else if (!byKey.has(key)) bundleAt(key, null).idea = localIdea(idea);
  }

  // Each record's idea, for a bundle with none yet, and a record alone as a bundle.
  for (const [id, r] of recordOf) {
    const bundle = byKey.get(id);
    if (bundle?.idea) continue;
    /** @type {Idea | null} */
    let idea = null;
    if (r.idea && "file" in r.idea) {
      const file = r.idea.file;
      const found = local.find((i) => i.path === file || i.file === baseName(file));
      idea = found ? localIdea(found) : null;
    } else if (r.idea && "issue" in r.idea) idea = issueIdea(r.idea.issue);
    (bundle ?? bundleAt(id, id)).idea = idea;
  }

  /** @param {number} n */
  const hasIssue = (n) =>
    [...byKey.values()].some(
      (b) =>
        b.parts.some((p) => p.issue === n) || (b.idea?.kind === "issue" && b.idea.number === n),
    );
  for (const issue of issues) {
    if (hasIssue(issue.number)) continue;
    bundleAt(String(issue.number), null).idea = {
      kind: "issue",
      number: issue.number,
      title: issue.title,
      url: issue.url,
      ...issueTimes(issue.number),
    };
  }

  /** @param {Run} run @returns {string | null} */
  const runBundle = (run) =>
    norm(run.bundle) ??
    listedRun.get(run.dir) ??
    (run.issue ? (listedIssue.get(run.issue.number) ?? null) : null);

  /** @param {Run} run @param {number | null} n @returns {Part} */
  const runPart = (run, n) => {
    /** @type {Part} */
    const part = {
      file: null,
      path: null,
      title: n ? (run.issue?.title ?? "") : run.dir,
      issue: n,
      issueUrl: n ? (run.issue?.url ?? issueUrl(n)) : null,
      ...partIssueTimes(n),
      lint: null,
      run: partRun(run),
      pr: null,
      images: 0,
      modifiedAt: null,
      blockedBy: [],
      blockedByDrafts: [],
      scope: [],
    };
    runOf.set(part, run);
    return part;
  };

  for (const [n, run] of newest) {
    if (posted.has(n)) continue;
    const id = runBundle(run);
    if (id && !byKey.get(id)?.parts.length) {
      const bundle = bundleAt(id, id);
      if (!bundle.idea) bundle.idea = issueIdea(n);
      bundle.parts = [runPart(run, n)];
      posted.set(n, bundle);
      continue;
    }
    const key = String(n);
    const existing = byKey.get(key);
    if (existing?.parts.length) continue;
    // an open issue listed as having no draft here, built from another checkout
    const bundle = existing ?? bundleAt(key, null);
    if (!existing)
      bundle.idea = {
        kind: "issue",
        number: n,
        title: run.issue?.title ?? null,
        url: run.issue?.url ?? null,
        ...issueTimes(n),
      };
    bundle.parts = [runPart(run, n)];
  }
  // A run with no issue in its record still shows, by its directory (or its
  // bundle's ID, when that bundle has no packet yet).
  for (const run of runs)
    if (!run.issue) {
      const named = runBundle(run);
      const id = named && !byKey.get(named)?.parts.length ? named : null;
      const bundle = bundleAt(id ?? run.dir, id);
      if (!bundle.parts.length) bundle.parts = [runPart(run, null)];
    }

  // A record minted for an issue (by `build` or `archive`) that a draft in
  // another bundle was posted as is a duplicate: the issue's runs went to the
  // draft's bundle, so it has no parts and would sit at `idea` forever.
  for (const [key, bundle] of byKey) {
    if (bundle.parts.length || bundle.idea?.kind !== "issue") continue;
    const owner = posted.get(bundle.idea.number);
    if (owner && owner !== bundle) byKey.delete(key);
  }

  /** PRs newest (highest number) first. */
  const byNumber = [...prs].sort((a, b) => b.number - a.number);
  /** @param {Pr | undefined} pr @returns {Part["pr"]} */
  const prView = (pr) =>
    pr
      ? {
          number: pr.number,
          url: pr.url,
          state: pr.state,
          createdAt: pr.createdAt ?? null,
          updatedAt: pr.updatedAt ?? null,
        }
      : null;
  const items = [...byKey.values()];
  for (const bundle of items) {
    const record = bundle.id ? recordOf.get(bundle.id) : undefined;
    const id8 = bundle.id ? bundle.id.slice(0, 8) : null;
    /** The PRs this bundle's ID joins: its record's, and those from its `id8` branches. */
    const joined = byNumber.filter(
      (p) =>
        record?.prs?.includes(p.number) ||
        record?.branches?.includes(p.headRefName) ||
        (id8 && new RegExp(`^factory/\\d+-${id8}-`).test(p.headRefName)),
    );
    for (const part of bundle.parts) {
      const run = runOf.get(part);
      const issue = part.issue;
      part.pr = prView(
        (run?.branch ? byNumber.find((p) => p.headRefName === run.branch) : undefined) ??
          (issue ? joined.find((p) => p.headRefName.startsWith(`factory/${issue}-`)) : undefined) ??
          joined[0] ??
          (issue ? byNumber.find((p) => p.headRefName.startsWith(`factory/${issue}-`)) : undefined),
      );
    }
    bundle.stage = stageOf(bundle.parts);
    // An archived record overrides the stage the parts give, merged included.
    bundle.archived = record?.archived ?? null;
    if (bundle.archived) bundle.stage = "archived";
    bundle.draft = record?.draft ?? null;
    // Created: the record's `created`, else the oldest local time; GitHub's
    // times count only toward updated.
    const times = fileTimes(bundle);
    const recorded = record?.created ? Date.parse(record.created) : Number.NaN;
    bundle.created = Number.isNaN(recorded) ? oldest(times) : recorded;
    bundle.updated = latest([...times, ...githubTimes(bundle)]);
  }
  return items;
}

/**
 * The bundles sorted by `updated`, newest first, with those of unknown time
 * last; ties keep their order. Leaves `list` as it was. The board's cards
 * come in this order, so a bundle whose issue or PR just
 * changed on GitHub moves to the top.
 * @param {Bundle[]} list
 * @returns {Bundle[]}
 */
export const byUpdated = (list) =>
  [...list].sort((a, b) => {
    if (a.updated === b.updated) return 0;
    if (a.updated === null) return 1;
    if (b.updated === null) return -1;
    return b.updated - a.updated;
  });

/**
 * The bundles the Bundles list shows: all but the merged and archived ones, in order.
 * @param {Bundle[]} list
 * @returns {Bundle[]}
 */
export const listedBundles = (list) =>
  list.filter((bundle) => bundle.stage !== "merged" && bundle.stage !== "archived");

/** The stages in the order they come, for the Bundles screen's filter. */
export const STAGES = /** @type {const} */ ([
  "idea",
  "draft",
  "posted",
  "built",
  "merged",
  "archived",
]);

/** The stages the Bundles list shows until you choose: all but merged and archived. */
export const DEFAULT_STAGES = STAGES.filter((s) => s !== "merged" && s !== "archived");

/**
 * How many bundles are at each stage.
 * @param {Bundle[]} list
 * @returns {Record<Stage, number>}
 */
export function stageCounts(list) {
  /** @type {Record<string, number>} */
  const counts = Object.fromEntries(STAGES.map((s) => [s, 0]));
  for (const bundle of list) counts[bundle.stage] = (counts[bundle.stage] ?? 0) + 1;
  return /** @type {Record<Stage, number>} */ (counts);
}

/**
 * The bundles at one of `stages`, in order.
 * @param {Bundle[]} list
 * @param {readonly string[]} stages
 */
export const bundlesAt = (list, stages) => list.filter((bundle) => stages.includes(bundle.stage));

/**
 * The bundles the Merged screen lists: those at stage merged, whose packet
 * has a merged PR (an archived bundle is at stage archived), newest first by
 * `updated`.
 * @param {Bundle[]} list
 * @returns {Bundle[]}
 */
export const mergedBundles = (list) => byUpdated(bundlesAt(list, ["merged"]));

/**
 * The bundles the Archived screen lists: those at stage archived (one whose
 * PRs are all merged included), newest archived first by `archived`. Ties,
 * and those with no time, come in `byUpdated`'s order, the timeless last.
 * Leaves `list` as it was.
 * @param {Bundle[]} list
 * @returns {Bundle[]}
 */
export const archivedBundles = (list) => {
  const at = (/** @type {Bundle} */ bundle) => {
    const time = bundle.archived ? Date.parse(bundle.archived) : Number.NaN;
    return Number.isNaN(time) ? null : time;
  };
  return byUpdated(bundlesAt(list, ["archived"])).sort((a, b) => {
    const ta = at(a);
    const tb = at(b);
    if (ta === tb) return 0;
    if (ta === null) return 1;
    if (tb === null) return -1;
    return tb - ta;
  });
};

/**
 * What POST /api/bundles/archive names a bundle by: its ID, or for an issue
 * bundle with no ID its issue (the server mints it a record). A bundle with no
 * ID whose idea is a local file has none, and cannot be archived.
 * @param {Bundle} bundle
 * @returns {{ id: string } | { issue: number } | null}
 */
export function archiveTargetOf(bundle) {
  if (bundle.id) return { id: bundle.id };
  if (bundle.idea?.kind === "issue") return { issue: bundle.idea.number };
  return null;
}

/**
 * The bundle a reference names: its key or bundle ID, or failing that the
 * bundle whose draft file is `ref` or whose draft key is `ref`, or
 * whose local idea's key is `ref`, or whose issue (or idea's issue) is the
 * number `ref`. A job's `ref` (GET /api/jobs) is one of these, and so is an
 * old `#/bundles/<key>` or `#/work/<key>` link.
 * @param {Bundle[]} list
 * @param {string | null | undefined} ref
 * @returns {Bundle | undefined}
 */
export function findBundle(list, ref) {
  if (!ref) return undefined;
  const lower = ref.toLowerCase();
  const byKey = list.find((b) => b.key === ref || (b.id !== null && b.id === lower));
  if (byKey) return byKey;
  const byFile = list.find(
    (b) =>
      b.parts.some((p) => p.file === ref || (p.file && reviseTarget(p.file) === ref)) ||
      (b.idea?.kind === "local" && b.idea.file.replace(/\.md$/, "") === ref),
  );
  if (byFile) return byFile;
  if (!/^\d+$/.test(ref)) return undefined;
  const n = Number(ref);
  return list.find(
    (b) => b.parts.some((p) => p.issue === n) || (b.idea?.kind === "issue" && b.idea.number === n),
  );
}
