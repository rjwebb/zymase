// @ts-check
/**
 * The bundles for the Bundles screen. A bundle is an idea with its packets
 * (one, or the parts of a split, made by `draft` or by a later `revise`), the
 * issues they are posted as, their build runs and their PRs. It is keyed by
 * its draft key (part 1's file name without `.md`), and is built from what
 * GET /api/ideas, GET /api/packets, GET /api/runs and GET /api/prs return.
 * Pure, so it is tested without a DOM.
 */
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
 * }} Run
 */

/**
 * GET /api/ideas's response.
 * @typedef {{
 *   local: { file: string, path: string, title: string, text: string, stage: string, issue?: number }[],
 *   issues: { number: number, title: string, url: string }[],
 *   issuesError?: string,
 * }} Ideas
 */

/**
 * A pull request as GET /api/prs returns it.
 * @typedef {{ number: number, title: string, url: string, state: string, headRefName: string }} Pr
 */

/**
 * A bundle's idea: a local idea file, or the GitHub issue the draft came from.
 * @typedef {{ kind: "local", file: string, path: string, title: string, text: string }
 *   | { kind: "issue", number: number, title: string | null, url: string | null }} Idea
 */

/**
 * A part's latest run, with the link to its branch's PRs.
 * @typedef {{ dir: string, finishedAt: number, state: string, reasons: string[], cost: number,
 *   branch: string | null, prs: string | null }} PartRun
 */

/**
 * One packet of a bundle (file and path are null for a run with no draft here).
 * @typedef {{
 *   file: string | null,
 *   path: string | null,
 *   title: string,
 *   issue: number | null,
 *   issueUrl: string | null,
 *   part: number,
 *   of: number,
 *   lint: { missing: string[], warnings: string[] } | null,
 *   run: PartRun | null,
 *   pr: { number: number, url: string, state: string } | null,
 * }} Part
 */

/**
 * @typedef {"idea" | "draft" | "posted" | "built" | "merged"} Stage
 * @typedef {{ key: string, idea: Idea | null, parts: Part[], stage: Stage }} Bundle
 */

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
 * A bundle's stage: idea with no draft, merged once every part's PR is merged,
 * built once a part has a run, draft while a part has no issue, else posted.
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

/**
 * The bundles: each draft (a split's parts, from `draft` or `revise`, grouped
 * under part 1's key) with its idea and each part's newest run; then each
 * local idea and each open GitHub issue with no draft; then each run whose
 * issue has no draft. A part's PR is the newest PR from its run's branch or,
 * failing that, the newest from a `factory/<issue>-` branch.
 * @param {{ ideas: Ideas, packets: import("./targets.mjs").Packet[], runs: Run[], prs?: Pr[] }} sources
 * @returns {Bundle[]}
 */
export function bundles({ ideas, packets, runs, prs = [] }) {
  const local = ideas?.local ?? [];
  const issues = ideas?.issues ?? [];
  // The repository's issue URL prefix, from any issue URL we have, to link an issue by number.
  const anyUrl = [...issues.map((i) => i.url), ...runs.map((r) => r.issue?.url)].find(Boolean);
  const issuesUrl = anyUrl ? anyUrl.replace(/\/\d+$/, "") : null;

  /** The newest run of each issue (runs come newest first). */
  /** @type {Map<number, Run>} */
  const newest = new Map();
  for (const run of runs) {
    const n = run.issue?.number;
    if (n != null && !newest.has(n)) newest.set(n, run);
  }

  /** PRs newest (highest number) first. */
  const byNumber = [...prs].sort((a, b) => b.number - a.number);
  /**
   * @param {number | null} issue
   * @param {Run | undefined} run
   * @returns {Part["pr"]}
   */
  const prOf = (issue, run) => {
    const pr =
      (run?.branch ? byNumber.find((p) => p.headRefName === run.branch) : undefined) ??
      (issue ? byNumber.find((p) => p.headRefName.startsWith(`factory/${issue}-`)) : undefined);
    return pr ? { number: pr.number, url: pr.url, state: pr.state } : null;
  };

  /** @param {number | null} n */
  const issueUrl = (n) =>
    n ? (newest.get(n)?.issue?.url ?? (issuesUrl ? `${issuesUrl}/${n}` : null)) : null;

  /** @type {Map<string, Part[]>} */
  const drafts = new Map();
  for (const p of packets) {
    const key = reviseTarget(p.file, p.part);
    const run = p.issue ? newest.get(p.issue) : undefined;
    /** @type {Part} */
    const part = {
      file: p.file,
      path: p.path,
      title: p.title,
      issue: p.issue,
      issueUrl: issueUrl(p.issue),
      part: p.part,
      of: p.of,
      lint: { missing: p.missing ?? [], warnings: p.warnings ?? [] },
      run: run ? partRun(run) : null,
      pr: prOf(p.issue, run),
    };
    drafts.set(key, [...(drafts.get(key) ?? []), part]);
  }

  /** @param {string} key @returns {Idea | null} */
  const ideaOf = (key) => {
    const idea = local.find((i) => i.file.replace(/\.md$/, "") === key);
    if (idea)
      return {
        kind: "local",
        file: idea.file,
        path: idea.path,
        title: idea.title,
        text: idea.text,
      };
    if (!/^\d+$/.test(key)) return null;
    const number = Number(key);
    const issue = issues.find((i) => i.number === number);
    const run = newest.get(number);
    return {
      kind: "issue",
      number,
      title: issue?.title ?? run?.issue?.title ?? null,
      url: issue?.url ?? issueUrl(number),
    };
  };

  /** @type {Bundle[]} */
  const items = [];
  const posted = new Set();
  for (const [key, list] of drafts) {
    const parts = list.sort((a, b) => a.part - b.part);
    for (const p of parts) if (p.issue) posted.add(p.issue);
    items.push({ key, idea: ideaOf(key), parts, stage: stageOf(parts) });
  }
  for (const idea of local) {
    const key = idea.file.replace(/\.md$/, "");
    if (!drafts.has(key)) items.push({ key, idea: ideaOf(key), parts: [], stage: "idea" });
  }
  for (const issue of issues) {
    const key = String(issue.number);
    if (drafts.has(key) || items.some((i) => i.key === key)) continue;
    items.push({
      key,
      idea: { kind: "issue", number: issue.number, title: issue.title, url: issue.url },
      parts: [],
      stage: "idea",
    });
  }
  for (const [n, run] of newest) {
    if (posted.has(n)) continue;
    const key = String(n);
    const existing = items.find((i) => i.key === key);
    /** @type {Part} */
    const part = {
      file: null,
      path: null,
      title: run.issue?.title ?? "",
      issue: n,
      issueUrl: run.issue?.url ?? issueUrl(n),
      part: 1,
      of: 1,
      lint: null,
      run: partRun(run),
      pr: prOf(n, run),
    };
    if (existing && !existing.parts.length) {
      // an open issue listed as having no draft here, built from another checkout
      existing.parts = [part];
      existing.stage = stageOf(existing.parts);
    } else if (!existing)
      items.push({
        key,
        idea: {
          kind: "issue",
          number: n,
          title: run.issue?.title ?? null,
          url: run.issue?.url ?? null,
        },
        parts: [part],
        stage: stageOf([part]),
      });
  }
  // A run with no issue in its record still shows, by its directory.
  for (const run of runs)
    if (!run.issue) {
      /** @type {Part} */
      const part = {
        file: null,
        path: null,
        title: run.dir,
        issue: null,
        issueUrl: null,
        part: 1,
        of: 1,
        lint: null,
        run: partRun(run),
        pr: prOf(null, run),
      };
      items.push({ key: run.dir, idea: null, parts: [part], stage: stageOf([part]) });
    }
  return items;
}

/**
 * The bundles the Bundles list shows: all but the merged ones, in order.
 * @param {Bundle[]} list
 * @returns {Bundle[]}
 */
export const listedBundles = (list) => list.filter((bundle) => bundle.stage !== "merged");

/** The stages in the order they come, for the Bundles screen's filter. */
export const STAGES = /** @type {const} */ (["idea", "draft", "posted", "built", "merged"]);

/** The stages the Bundles list shows until you choose: all but merged. */
export const DEFAULT_STAGES = STAGES.filter((s) => s !== "merged");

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
 * The bundle a reference names: its key, or failing that the bundle with a
 * part whose draft file is `ref`, or whose issue (or idea's issue) is the
 * number `ref`. A job's `ref` (GET /api/jobs) is one of these.
 * @param {Bundle[]} list
 * @param {string | null | undefined} ref
 * @returns {Bundle | undefined}
 */
export function findBundle(list, ref) {
  if (!ref) return undefined;
  const byKey = list.find((b) => b.key === ref);
  if (byKey) return byKey;
  const byFile = list.find((b) => b.parts.some((p) => p.file === ref));
  if (byFile) return byFile;
  if (!/^\d+$/.test(ref)) return undefined;
  const n = Number(ref);
  return list.find(
    (b) => b.parts.some((p) => p.issue === n) || (b.idea?.kind === "issue" && b.idea.number === n),
  );
}
