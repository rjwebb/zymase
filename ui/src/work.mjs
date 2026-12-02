// @ts-check
/**
 * The pieces of work for the Work screen: each idea joined to its draft (or
 * the parts of a split) and each part's latest run, from what GET /api/ideas,
 * GET /api/packets and GET /api/runs return. Pure, so it is tested without a DOM.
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
 * An item's idea: a local idea file, or the GitHub issue the draft came from.
 * @typedef {{ kind: "local", file: string, path: string, title: string, text: string }
 *   | { kind: "issue", number: number, title: string | null, url: string | null }} Idea
 */

/**
 * A part's latest run, with the link to its branch's PRs.
 * @typedef {{ dir: string, finishedAt: number, state: string, reasons: string[], cost: number,
 *   branch: string | null, prs: string | null }} PartRun
 */

/**
 * One draft of an item (file and path are null for a run with no draft here).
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
 * }} Part
 */

/**
 * @typedef {"idea" | "draft" | "posted" | "built"} Stage
 * @typedef {{ key: string, idea: Idea | null, parts: Part[], stage: Stage }} WorkItem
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
 * An item's stage: idea with no draft, draft while a part has no issue,
 * built once a part has a run, else posted.
 * @param {Part[]} parts
 * @returns {Stage}
 */
const stageOf = (parts) => {
  if (!parts.length) return "idea";
  if (parts.some((p) => p.run)) return "built";
  if (parts.some((p) => p.file && !p.issue)) return "draft";
  return "posted";
};

/**
 * One item per piece of work: each draft (a split's parts grouped under part
 * 1's key) with its idea and each part's newest run; then each local idea and
 * each open GitHub issue with no draft; then each run whose issue has no draft.
 * @param {{ ideas: Ideas, packets: import("./targets.mjs").Packet[], runs: Run[] }} sources
 * @returns {WorkItem[]}
 */
export function workItems({ ideas, packets, runs }) {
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

  /** @type {WorkItem[]} */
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
    };
    if (existing && !existing.parts.length) {
      // an open issue listed as having no draft here, built from another checkout
      existing.parts = [part];
      existing.stage = "built";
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
        stage: "built",
      });
  }
  // A run with no issue in its record still shows, by its directory.
  for (const run of runs)
    if (!run.issue)
      items.push({
        key: run.dir,
        idea: null,
        parts: [
          {
            file: null,
            path: null,
            title: run.dir,
            issue: null,
            issueUrl: null,
            part: 1,
            of: 1,
            lint: null,
            run: partRun(run),
          },
        ],
        stage: "built",
      });
  return items;
}
