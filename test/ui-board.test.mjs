// @ts-check
import { describe, expect, it } from "vitest";
import {
  blockerPlan,
  board,
  buildLabel,
  COLUMN_TITLES,
  COLUMNS,
  cardPlace,
  draftBlockers,
  dropStep,
  jobPillText,
  liveJobs,
  matchesCard,
  namesBundle,
  nextAction,
  postPart,
  stepButton,
  stepEffects,
  stepEstimate,
  stepPlan,
  waitingCount,
} from "../ui/src/board.mjs";
import { bundles } from "../ui/src/work.mjs";

const URL = "https://github.com/o/r/issues";

/** @param {Partial<import("../ui/src/work.mjs").DraftPacket> & { file: string }} p */
const packet = (p) => ({
  path: `.factory/packets/${p.file}`,
  title: p.file,
  issue: null,
  missing: [],
  warnings: [],
  ...p,
});

/** @param {string} file @param {string} title */
const local = (file, title) => ({
  file,
  path: `.factory/ideas/${file}`,
  title,
  text: `${title}\n`,
  stage: "idea",
});

/** @param {number} number @param {number} finishedAt @param {number} [cost] */
const run = (number, finishedAt, cost = 1) => ({
  dir: `${number}-${finishedAt}`,
  finishedAt,
  issue: { number, title: `Issue ${number}`, url: `${URL}/${number}` },
  state: "PR_READY",
  reasons: [],
  cost,
  branch: `factory/${number}-x`,
  commits: [],
});

/** @param {number} issue @param {string} state @param {string} [updatedAt] */
const pr = (issue, state, updatedAt = "2026-01-01T00:00:00Z") => ({
  number: 1000 + issue,
  title: `PR for ${issue}`,
  url: `https://github.com/o/r/pull/${1000 + issue}`,
  state,
  headRefName: `factory/${issue}-x`,
  updatedAt,
});

/**
 * A job (GET /api/jobs).
 * @param {string} id @param {string} command @param {string} target
 * @param {"running" | "waiting" | "done"} state @param {string} ref
 * @returns {import("../ui/src/board.mjs").Job}
 */
const job = (id, command, target, state, ref) => ({
  id,
  command,
  target,
  state,
  ref,
  exitCode: null,
  startedAt: 0,
  terminal: null,
  cost: 0,
});

/** Three sibling drafts of one idea, `s` and `s-2` posted as #11 and #12, `s-3` not. */
const siblings = () => [
  packet({ file: "s.md", issue: 11 }),
  packet({ file: "s-2.md", issue: 12 }),
  packet({ file: "s-3.md" }),
];

/** @param {any} sources */
const all = (sources) =>
  bundles({ ideas: { local: [], issues: [] }, packets: [], runs: [], ...sources });

/** The keys of a cell's cards. @param {{ cards: { key: string }[] }} cell */
const keys = (cell) => cell.cards.map((c) => c.key);

describe("board search", () => {
  it("finds ideas by title and distinguishes same-title drafts by file or ID", () => {
    const list = all({
      ideas: { local: [local("one.md", "Make navigation clearer")], issues: [] },
      packets: [
        packet({
          file: "alpha.md",
          title: "A shared title",
          bundle: "abc12345-1111-2222-3333-444444444444",
        }),
        packet({ file: "beta.md", title: "A shared title" }),
      ],
    });
    const { top } = board(list, [], []);
    expect(matchesCard(top.ideas.cards[0], " NAVIGation ")).toBe(true);
    const drafts = top.toBuild.cards;
    expect(drafts.filter((card) => matchesCard(card, "shared title"))).toHaveLength(2);
    expect(
      drafts.filter((card) => matchesCard(card, "abc12345")).map((card) => card.part?.file),
    ).toEqual(["alpha.md"]);
    expect(
      drafts.filter((card) => matchesCard(card, "beta.md")).map((card) => card.part?.file),
    ).toEqual(["beta.md"]);
  });

  it("matches exact issue and pull request numbers with or without a hash", () => {
    const list = all({ packets: siblings(), runs: [run(11, 100)], prs: [pr(11, "OPEN")] });
    const [card] = board(list, [], []).top.toMerge.cards;
    for (const term of ["11", "#11", "1011", " #1011 "]) expect(matchesCard(card, term)).toBe(true);
    expect(matchesCard(card, "#1")).toBe(false);
    expect(matchesCard(card, "#12")).toBe(false);
  });
});

describe("board", () => {
  it("returns only the top cells, with no rows", () => {
    expect(Object.keys(board(all({ packets: siblings() }), [], []))).toEqual(["top"]);
  });

  it("puts a written draft with no job in Ready to Build", () => {
    const list = all({ packets: [packet({ file: "a-draft.md" })] });
    expect(keys(board(list, [], []).top.toBuild)).toEqual(["a-draft"]);
    expect(COLUMNS).not.toContain("review");
    expect(COLUMN_TITLES).not.toHaveProperty("review");
    expect(COLUMN_TITLES.toBuild).toBe("Ready to Build");
    expect(COLUMN_TITLES.toMerge).toBe("Ready to Merge");
  });

  it("puts an idea in Ideas and a draft not posted in Ready to Build, each one card", () => {
    const list = all({
      ideas: { local: [local("an-idea.md", "An idea")], issues: [] },
      packets: [packet({ file: "a-draft.md" })],
    });
    const { top } = board(list, [], []);
    expect(keys(top.ideas)).toEqual(["an-idea"]);
    expect(keys(top.toBuild)).toEqual(["a-draft"]);
    expect(cardPlace(top.ideas.cards[0])).toBe("idea");
    expect(cardPlace(top.toBuild.cards[0])).toBe("draft");
    expect(nextAction(top.ideas.cards[0])).toEqual({ action: "draft", disabled: false });
    expect(nextAction(top.toBuild.cards[0])).toEqual({ action: "post", disabled: false });
  });

  it("puts a written draft whose draft job is running in Drafting, with no next step", () => {
    const list = all({ packets: [packet({ file: "a-draft.md" })] });
    const jobs = [job("d", "draft", ".factory/ideas/a-draft.md", "running", "a-draft")];
    const { top } = board(list, jobs, []);
    expect(keys(top.toBuild)).toEqual([]);
    expect(keys(top.drafting)).toEqual(["a-draft"]);
    expect(nextAction(top.drafting.cards[0])).toBeNull();
  });

  it("puts a written draft whose revise job is running in Drafting, with no next step", () => {
    const list = all({ packets: [packet({ file: "a-draft.md" })] });
    const jobs = [job("r", "revise", "a-draft", "running", "a-draft")];
    const { top } = board(list, jobs, []);
    expect(keys(top.toBuild)).toEqual([]);
    expect(keys(top.drafting)).toEqual(["a-draft"]);
    expect(cardPlace(top.drafting.cards[0])).toBe("draft");
    expect(nextAction(top.drafting.cards[0])).toBeNull();
  });

  it("puts a written draft in Ready to Build once its revise job is done", () => {
    const list = all({ packets: [packet({ file: "a-draft.md" })] });
    const jobs = [job("r", "revise", "a-draft", "done", "a-draft")];
    const { top } = board(list, jobs, []);
    expect(keys(top.drafting)).toEqual([]);
    expect(keys(top.toBuild)).toEqual(["a-draft"]);
    expect(nextAction(top.toBuild.cards[0])).toEqual({ action: "post", disabled: false });
  });

  it("gives two sibling drafts two cards, each with Post as its step", () => {
    const list = all({ packets: [packet({ file: "s.md" }), packet({ file: "s-2.md" })] });
    const { top } = board(list, [], []);
    expect(keys(top.toBuild)).toEqual(["s", "s-2"]);
    expect(top.toBuild.cards.map((c) => c.part?.file)).toEqual(["s.md", "s-2.md"]);
    for (const card of top.toBuild.cards) {
      expect(cardPlace(card)).toBe("draft");
      expect(postPart(card)).toBe(card.part);
      expect(nextAction(card)).toEqual({ action: "post", disabled: false });
    }
  });

  it("gives each sibling of a bundle its own card in its own column", () => {
    const list = all({
      packets: siblings(),
      runs: [run(12, 200), run(11, 100)],
      prs: [pr(11, "OPEN")],
    });
    const { top } = board(list, [], []);
    expect(top.toMerge.cards.map((c) => c.part?.issue)).toEqual([11]);
    expect(top.building.cards.map((c) => c.part?.issue)).toEqual([12]);
    expect(top.toBuild.cards.map((c) => c.part?.file)).toEqual(["s-3.md"]);
  });

  it("moves only the sibling being revised to Drafting", () => {
    const jobs = [job("r", "revise", "s-3", "running", "s-3")];
    const { top } = board(all({ packets: siblings() }), jobs, []);
    expect(keys(top.drafting)).toEqual(["s-3"]);
    expect(keys(top.toBuild)).toEqual(["s", "s-2"]);
  });

  it("puts a posted bundle in Ready to Build", () => {
    const list = all({ packets: [packet({ file: "one.md", issue: 7 })] });
    const { top } = board(list, [], []);
    expect(keys(top.toBuild)).toEqual(["one"]);
    expect(cardPlace(top.toBuild.cards[0])).toBe("posted as #7");
    expect(nextAction(top.toBuild.cards[0])).toEqual({ action: "build", disabled: false });
  });

  it("orders the cards newest first within each column", () => {
    const list = all({
      packets: [
        packet({ file: "old.md", modifiedAt: 1 }),
        packet({ file: "new.md", modifiedAt: 3 }),
        packet({ file: "mid.md", modifiedAt: 2 }),
      ],
    });
    expect(keys(board(list, [], []).top.toBuild)).toEqual(["new", "mid", "old"]);
  });

  it("puts the newest local idea first in Ideas", () => {
    const list = all({
      ideas: {
        local: [
          { ...local("old.md", "Old"), modifiedAt: 1 },
          { ...local("new.md", "New"), modifiedAt: 2 },
        ],
        issues: [],
      },
    });
    expect(keys(board(list, [], []).top.ideas)).toEqual(["new", "old"]);
  });

  it("puts an idea whose draft job is running in Drafting, with no next step", () => {
    const list = all({ ideas: { local: [local("an-idea.md", "An idea")], issues: [] } });
    const jobs = [job("d", "draft", ".factory/ideas/an-idea.md", "running", "an-idea")];
    const { top } = board(list, jobs, []);
    expect(keys(top.ideas)).toEqual([]);
    expect(keys(top.drafting)).toEqual(["an-idea"]);
    const card = top.drafting.cards[0];
    expect(card.jobs.map((j) => j.id)).toEqual(["d"]);
    expect(cardPlace(card)).toBe("idea · drafting");
    expect(nextAction(card)).toBeNull();
  });

  it("keeps an idea in Ideas once its draft job is done without a draft", () => {
    const list = all({ ideas: { local: [local("an-idea.md", "An idea")], issues: [] } });
    const jobs = [job("d", "draft", ".factory/ideas/an-idea.md", "done", "an-idea")];
    const { top } = board(list, jobs, []);
    expect(keys(top.ideas)).toEqual(["an-idea"]);
    expect(keys(top.drafting)).toEqual([]);
    expect(cardPlace(top.ideas.cards[0])).toBe("idea");
    expect(nextAction(top.ideas.cards[0])).toEqual({ action: "draft", disabled: false });
  });

  it("puts a packet with a run in Building and leaves one whose PR is merged off", () => {
    const list = all({
      packets: siblings(),
      runs: [run(12, 200), run(11, 100)],
      prs: [pr(11, "MERGED")],
    });
    const { top } = board(list, [], []);
    const cards = Object.values(top).flatMap((cell) => cell.cards);
    expect(cards.some((c) => c.part?.issue === 11)).toBe(false);
    expect(top.building.cards.map((c) => c.part?.issue)).toEqual([12]);
    expect(nextAction(top.building.cards[0])).toEqual({ action: "build", disabled: false });
  });

  it("puts a packet whose build job is running in Building", () => {
    const jobs = [job("j1", "build", "11", "running", "11")];
    const { top } = board(all({ packets: siblings() }), jobs, []);
    expect(top.building.cards.map((c) => c.part?.issue)).toEqual([11]);
    expect(nextAction(top.building.cards[0])).toBeNull();
  });
});

describe("cardPlace", () => {
  it("says draft, or posted as #n", () => {
    const { top } = board(all({ packets: siblings() }), [], []);
    expect(top.toBuild.cards.map(cardPlace)).toEqual(["posted as #11", "posted as #12", "draft"]);
  });
});

describe("board: blocked by a sibling draft", () => {
  it("lists an unposted sibling in blockedByDrafts, and can still be posted", () => {
    const list = all({
      packets: [
        packet({ file: "s.md", title: "First change" }),
        packet({ file: "s-2.md", blockedByDrafts: ["s"] }),
      ],
    });
    const card = board(list, [], []).top.toBuild.cards.find((c) => c.key === "s-2");
    expect(card?.blockedByDrafts).toEqual([{ key: "s", title: "First change" }]);
    expect(card?.blockedBy).toEqual([]);
    expect(nextAction(/** @type {any} */ (card))).toEqual({ action: "post", disabled: false });
    expect(stepPlan(/** @type {any} */ (card), [])).toMatchObject({
      command: "post",
      target: ".factory/packets/s-2.md",
    });
  });

  it("does not list a posted sibling, nor a draft not here", () => {
    const list = all({
      packets: [
        packet({ file: "s.md", issue: 11 }),
        packet({ file: "s-2.md", blockedByDrafts: ["s", "gone"] }),
      ],
    });
    const card = board(list, [], []).top.toBuild.cards.find((c) => c.key === "s-2");
    expect(card?.blockedByDrafts).toEqual([]);
    expect(draftBlockers(card?.part ?? null, list)).toEqual([]);
    expect(draftBlockers(null, list)).toEqual([]);
  });
});

describe("board: waiting jobs", () => {
  it("marks the packet's card for a waiting build", () => {
    const jobs = [job("j1", "build", "12", "waiting", "12")];
    const { top } = board(all({ packets: siblings(), runs: [run(12, 100)] }), jobs, []);
    const card = top.building.cards[0];
    expect(card.part?.issue).toBe(12);
    expect(card.waiting).toBe(true);
    expect(card.jobs.map((j) => j.id)).toEqual(["j1"]);
    expect(top.toBuild.cards.every((c) => !c.waiting)).toBe(true);
    expect(nextAction(card)).toMatchObject({ action: "answer", job: { id: "j1" } });
    expect(waitingCount(jobs)).toBe(1);
  });

  it("marks only the revised sibling's card for a waiting revise", () => {
    const jobs = [job("r", "revise", "s-2", "waiting", "s-2")];
    const { top } = board(all({ packets: siblings() }), jobs, []);
    const cards = Object.values(top).flatMap((cell) => cell.cards);
    expect(cards.filter((c) => c.waiting).map((c) => c.key)).toEqual(["s-2"]);
  });

  it("marks a single card for a waiting draft", () => {
    const list = all({ ideas: { local: [local("an-idea.md", "An idea")], issues: [] } });
    const jobs = [job("d", "draft", ".factory/ideas/an-idea.md", "waiting", "an-idea")];
    const { top } = board(list, jobs, []);
    expect(top.drafting.cards[0].waiting).toBe(true);
    expect(top.drafting.cards[0].jobs.map((j) => j.id)).toEqual(["d"]);
    expect(nextAction(top.drafting.cards[0])).toMatchObject({
      action: "answer",
      job: { id: "d" },
    });
  });
});

describe("job pills", () => {
  it("liveJobs drops done jobs and keeps running and waiting ones in order", () => {
    const jobs = [
      job("a", "build", "12", "running", "12"),
      job("b", "draft", "x", "done", "x"),
      job("c", "post", "y", "waiting", "y"),
    ];
    expect(liveJobs(jobs).map((j) => j.id)).toEqual(["a", "c"]);
  });

  it("does not take a brainstorm as naming the whole bundle", () => {
    expect(
      namesBundle(job("b", "brainstorm", "/r/.factory/ideas/an-idea.md", "running", "an-idea")),
    ).toBe(false);
  });

  it("jobPillText gives the command and the state", () => {
    expect(jobPillText(job("a", "build", "12", "running", "12"))).toBe("build · running");
    expect(jobPillText(job("d", "draft", "x", "waiting", "x"))).toBe("draft · waiting");
  });
});

describe("board: blocked packets", () => {
  it("blocks a packet by an open issue, and not once that issue is closed", () => {
    const packets = [
      packet({ file: "s.md", issue: 11 }),
      packet({ file: "s-2.md", issue: 12, blockedBy: [11, 5] }),
    ];
    const blocked = board(all({ packets }), [], [11, 12]).top.toBuild.cards[1];
    expect(blocked.blockedBy).toEqual([11]);
    expect(nextAction(blocked)).toEqual({ action: "build", disabled: true });
    const free = board(all({ packets }), [], [12]).top.toBuild.cards[1];
    expect(free.blockedBy).toEqual([]);
    expect(nextAction(free)).toEqual({ action: "build", disabled: false });
  });
});

/**
 * A queue entry (GET /api/queue).
 * @param {number} issue @param {string | null} waiting
 */
const queued = (issue, waiting) => ({
  issue,
  bundle: "b",
  approved: "2026-12-01T00:00:00Z",
  opts: {},
  waiting,
});

describe("board: queued packets", () => {
  it("keeps a queued packet in Ready to Build with its reason, and gives Unqueue as its step", () => {
    const list = all({ packets: [packet({ file: "one.md", issue: 7, blockedBy: [9] })] });
    const { top } = board(list, [], [7, 9], [queued(7, "blocked by #9")]);
    const card = top.toBuild.cards[0];
    expect(card.column).toBe("toBuild");
    expect(card.queued).toEqual({ approved: "2026-12-01T00:00:00Z", waiting: "blocked by #9" });
    expect(nextAction(card)).toEqual({ action: "unqueue", disabled: false });
  });

  it("still plans a queued packet's build now, with no Approve", () => {
    const list = all({ packets: [packet({ file: "one.md", issue: 7 })] });
    const card = board(list, [], [7], [queued(7, null)]).top.toBuild.cards[0];
    expect(dropStep(card, "building")).toBe("build");
    expect(stepPlan(card, [])).toMatchObject({ command: "build", target: "7", queue: null });
  });

  it("marks the queued sibling, and no other card", () => {
    const { top } = board(all({ packets: siblings() }), [], [11, 12], [queued(12, null)]);
    const [first, second, third] = top.toBuild.cards;
    expect(first.queued).toBeNull();
    expect(second.queued).toEqual({ approved: "2026-12-01T00:00:00Z", waiting: null });
    expect(nextAction(second)?.action).toBe("unqueue");
    expect(third.part?.file).toBe("s-3.md");
    expect(third.queued).toBeNull();
  });

  it("leaves cards unqueued without a queue", () => {
    const list = all({ packets: [packet({ file: "one.md", issue: 7 })] });
    expect(board(list, [], []).top.toBuild.cards[0].queued).toBeNull();
  });

  it("offers to approve a Ready to Build packet's build, blocked or not", () => {
    const packets = [
      packet({ file: "s.md", issue: 11 }),
      packet({ file: "s-2.md", issue: 12, blockedBy: [11] }),
    ];
    const [free, blocked] = board(all({ packets }), [], [11, 12]).top.toBuild.cards;
    expect(stepPlan(free, [])?.queue).toEqual({ command: "queue", target: "11", label: "Approve" });
    expect(stepPlan(blocked, [])).toMatchObject({
      command: "build",
      refusal: { issue: 11, offer: "Build #11 instead" },
      queue: { command: "queue", target: "12", label: "Approve, and build once #11 is merged" },
    });
  });

  it("offers no approval for a rebuild or for other steps", () => {
    const list = all({
      ideas: { local: [local("an-idea.md", "An idea")], issues: [] },
      packets: [packet({ file: "a-draft.md" }), packet({ file: "one.md", issue: 7 })],
      runs: [run(7, 100)],
      prs: [pr(7, "OPEN")],
    });
    const { top } = board(list, [], []);
    const draft = top.toBuild.cards.find((c) => c.key === "a-draft");
    expect(draft?.part?.issue).toBeNull();
    for (const card of [top.ideas.cards[0], draft, top.toMerge.cards[0]])
      expect(stepPlan(/** @type {any} */ (card), [])?.queue ?? null).toBeNull();
  });
});

describe("board: Ready to Merge", () => {
  it("puts a packet with a run and an open PR in Ready to Merge, with Build again… as its step", () => {
    const list = all({
      packets: [packet({ file: "one.md", issue: 7 })],
      runs: [run(7, 100)],
      prs: [pr(7, "OPEN")],
    });
    const { top } = board(list, [], []);
    expect(keys(top.toMerge)).toEqual(["one"]);
    expect(top.building.cards).toEqual([]);
    expect(nextAction(top.toMerge.cards[0])).toEqual({ action: "build", disabled: false });
    expect(stepPlan(top.toMerge.cards[0], [])?.target).toBe("7");
  });

  it("puts a packet whose run ended ESCALATE with an open PR in Ready to Merge", () => {
    const list = all({
      packets: [packet({ file: "one.md", issue: 7 })],
      runs: [{ ...run(7, 100), state: "ESCALATE" }],
      prs: [pr(7, "OPEN")],
    });
    expect(keys(board(list, [], []).top.toMerge)).toEqual(["one"]);
  });

  it("puts a packet with an open PR whose build job runs again in Building", () => {
    const list = all({
      packets: [packet({ file: "one.md", issue: 7 })],
      runs: [run(7, 100)],
      prs: [pr(7, "OPEN")],
    });
    const { top } = board(list, [job("j1", "build", "7", "running", "7")], []);
    expect(keys(top.building)).toEqual(["one"]);
    expect(top.toMerge.cards).toEqual([]);
  });

  it("labels a packet with an open PR Build again…, with or without a run", () => {
    for (const runs of [[run(7, 100)], []]) {
      const list = all({
        packets: [packet({ file: "one.md", issue: 7 })],
        runs,
        prs: [pr(7, "OPEN")],
      });
      expect(buildLabel(list[0].parts[0])).toBe("Build again…");
    }
  });

  it("labels a packet Build again… once it has a run, whatever its state or PR", () => {
    const escalated = all({
      packets: [packet({ file: "one.md", issue: 7 })],
      runs: [{ ...run(7, 100), state: "ESCALATE" }],
    });
    const closed = all({
      packets: [packet({ file: "one.md", issue: 7 })],
      runs: [run(7, 100)],
      prs: [pr(7, "CLOSED")],
    });
    for (const list of [escalated, closed])
      expect(buildLabel(list[0].parts[0])).toBe("Build again…");
  });

  it("labels a packet with no run and no PR Build…", () => {
    const list = all({ packets: [packet({ file: "one.md", issue: 7 })] });
    expect(buildLabel(list[0].parts[0])).toBe("Build…");
  });

  it("keeps a packet with a run and a closed PR in Building", () => {
    const list = all({
      packets: [packet({ file: "one.md", issue: 7 })],
      runs: [run(7, 100)],
      prs: [pr(7, "CLOSED")],
    });
    const { top } = board(list, [], []);
    expect(keys(top.building)).toEqual(["one"]);
    expect(top.toMerge.cards).toEqual([]);
  });
});

describe("board: merged bundles", () => {
  it("has no Merged column", () => {
    expect(COLUMNS).toEqual(["ideas", "drafting", "toBuild", "building", "toMerge"]);
    expect(COLUMN_TITLES.toMerge).toBe("Ready to Merge");
    expect(COLUMN_TITLES).not.toHaveProperty("review");
    expect(COLUMN_TITLES.toBuild).toBe("Ready to Build");
  });

  it("leaves bundles whose PRs are merged off the board", () => {
    const list = all({
      packets: [
        packet({ file: "one-a.md", issue: 200 }),
        packet({ file: "one-b.md", issue: 201 }),
        packet({ file: "kept.md", issue: 202 }),
      ],
      prs: [pr(200, "MERGED"), pr(201, "MERGED")],
    });
    expect(list.filter((b) => b.stage === "merged")).toHaveLength(2);
    const { top } = board(list, [], []);
    expect(Object.values(top).flatMap((cell) => keys(cell))).toEqual(["kept"]);
    expect(keys(top.toBuild)).toEqual(["kept"]);
  });
});

describe("board: archived bundles", () => {
  it("leaves archived bundles off the board", () => {
    const id = "0b5e0c1e-0000-4000-8000-000000000001";
    const list = all({
      packets: [packet({ file: "gone.md", bundle: id }), packet({ file: "kept.md" })],
      records: [
        {
          id,
          idea: null,
          packets: [],
          issues: [],
          runs: [],
          branches: [],
          prs: [],
          archived: "2026-01-01T00:00:00Z",
        },
      ],
    });
    const { top } = board(list, [], []);
    expect(Object.values(top).flatMap((cell) => keys(cell))).toEqual(["kept"]);
  });
});

/**
 * A job that ended: `took` seconds, costing `cost`, ended at `end` seconds.
 * @param {string} id @param {string} command @param {number} end @param {number} took
 * @param {number} cost @param {Partial<import("../ui/src/board.mjs").Job>} [more]
 * @returns {import("../ui/src/board.mjs").Job}
 */
const ended = (id, command, end, took, cost, more = {}) => ({
  ...job(id, command, "7", "done", ""),
  exitCode: 0,
  startedAt: (end - took) * 1000,
  endedAt: end * 1000,
  cost,
  ...more,
});

describe("stepEstimate", () => {
  it("takes the median time and cost of the command's jobs that ended well", () => {
    const jobs = [
      ended("a", "build", 100, 60, 1),
      ended("b", "build", 200, 180, 3),
      ended("c", "build", 300, 120, 2),
      ended("d", "draft", 400, 5000, 9),
      ended("e", "build", 500, 9000, 9, { exitCode: 1 }),
      ended("f", "build", 600, 9000, 9, { stopped: true }),
      ended("g", "build", 700, 9000, 9, { state: "running", endedAt: null }),
    ];
    expect(stepEstimate("build", jobs)).toEqual({ time: "2m", cost: 2, runs: 3 });
  });

  it("counts only the 10 most recent", () => {
    const jobs = [
      ...Array.from({ length: 5 }, (_, i) => ended(`old${i}`, "post", i + 1, 1, 7)),
      ...Array.from({ length: 10 }, (_, i) => ended(`new${i}`, "post", 1000 + i, 10, 0.5)),
    ];
    expect(stepEstimate("post", jobs)).toEqual({ time: "10s", cost: 0.5, runs: 10 });
  });

  it("is null with no such jobs", () => {
    expect(stepEstimate("build", [])).toBeNull();
    expect(stepEstimate("build", [ended("d", "draft", 1, 1, 1)])).toBeNull();
  });
});

describe("stepPlan", () => {
  it("describes only the selected GitHub writes in the confirm dialog", () => {
    const list = all({
      ideas: { local: [local("one.md", "An idea")], issues: [] },
      packets: [packet({ file: "two.md", issue: 7 }), packet({ file: "three.md" })],
    });
    const { top } = board(list, [], []);
    for (const card of [...top.ideas.cards, ...top.toBuild.cards]) {
      const plan = stepPlan(card, []);
      if (!plan) throw new Error("Expected a step");
      expect(stepEffects(plan, true)).toEqual(plan.does);
      const summary = stepEffects(plan, false).join(" ");
      if (plan.command === "post") expect(summary).toContain("Open a new GitHub issue");
      else {
        expect(summary).toContain("local");
        expect(summary).not.toMatch(/opens a|comments on|will see/);
      }
    }
  });

  it("drafts an idea from its source", () => {
    const list = all({ ideas: { local: [local("an-idea.md", "An idea")], issues: [] } });
    const plan = stepPlan(board(list, [], []).top.ideas.cards[0], []);
    expect(plan).toMatchObject({
      command: "draft",
      target: ".factory/ideas/an-idea.md",
      estimate: null,
      refusal: null,
    });
    expect(plan?.does.length).toBeGreaterThan(0);
    expect(plan?.does.join(" ")).toContain("so it lands in Ready to Build");
    expect(plan?.does.join(" ")).not.toContain("split");
    expect(plan?.does).toContain("Others with access to the repository will see it.");
  });

  it("posts a draft from its path, with no parts", () => {
    const list = all({ packets: [packet({ file: "a-draft.md" })] });
    const plan = stepPlan(board(list, [], []).top.toBuild.cards[0], []);
    expect(plan).toMatchObject({
      command: "post",
      target: ".factory/packets/a-draft.md",
      refusal: null,
    });
    expect(plan).not.toHaveProperty("parts");
    expect(plan?.does.join(" ")).toContain("Open a new GitHub issue");
  });

  it("posts a sibling draft's own path", () => {
    const { top } = board(all({ packets: siblings() }), [], [11]);
    const card = top.toBuild.cards.find((c) => c.key === "s-3");
    expect(stepPlan(/** @type {any} */ (card), [])).toMatchObject({
      command: "post",
      target: ".factory/packets/s-3.md",
    });
  });

  it("posts a draft in Ready to Build, with no Approve", () => {
    const list = all({ packets: [packet({ file: "a-draft.md" })] });
    const card = board(list, [], []).top.toBuild.cards[0];
    expect(card.column).toBe("toBuild");
    const plan = stepPlan(card, []);
    expect(plan).toMatchObject({ command: "post", target: ".factory/packets/a-draft.md" });
    expect(plan?.queue).toBeUndefined();
  });

  it("builds a posted packet's issue, with the estimate of earlier builds", () => {
    const list = all({ packets: [packet({ file: "one.md", issue: 7 })] });
    const plan = stepPlan(board(list, [], []).top.toBuild.cards[0], [
      ended("a", "build", 100, 60, 1),
    ]);
    expect(plan).toMatchObject({
      command: "build",
      target: "7",
      estimate: { time: "1m", cost: 1, runs: 1 },
      refusal: null,
    });
    expect(plan?.does.join(" ")).toContain("separate worktree");
  });

  it("refuses to build a blocked packet and offers its first open blocker", () => {
    const packets = [
      packet({ file: "s.md", issue: 11 }),
      packet({ file: "s-2.md", issue: 12, blockedBy: [5, 11] }),
    ];
    const blocked = board(all({ packets }), [], [5, 11, 12]).top.toBuild.cards[1];
    expect(stepPlan(blocked, [])).toMatchObject({
      command: "build",
      target: "12",
      refusal: {
        issue: 5,
        text: "blocked by #5, which isn't merged yet, so build would stop without doing anything",
        offer: "Build #5 instead",
      },
    });
  });

  it("refuses the blocker in turn when it is itself blocked by an open issue", () => {
    const packets = [
      packet({ file: "s.md", issue: 11 }),
      packet({ file: "s-2.md", issue: 12, blockedBy: [11] }),
      packet({ file: "s-3.md", issue: 13, blockedBy: [12] }),
    ];
    const cards = board(all({ packets }), [], [11, 12, 13]).top.toBuild.cards;
    expect(stepPlan(cards[2], [])?.refusal?.issue).toBe(12);
    expect(blockerPlan(12, cards, [])).toMatchObject({
      command: "build",
      target: "12",
      refusal: { issue: 11, offer: "Build #11 instead" },
    });
    expect(blockerPlan(11, cards, [])).toMatchObject({ target: "11", refusal: null });
    expect(blockerPlan(99, cards, [])).toMatchObject({ target: "99", refusal: null });
  });
});

describe("dropStep", () => {
  it("drafts an idea dropped on Drafting", () => {
    const list = all({ ideas: { local: [local("an-idea.md", "An idea")], issues: [] } });
    expect(dropStep(board(list, [], []).top.ideas.cards[0], "drafting")).toBe("draft");
  });

  it("builds a posted packet dropped on Building, blocked or not", () => {
    const packets = [
      packet({ file: "s.md", issue: 11 }),
      packet({ file: "s-2.md", issue: 12, blockedBy: [11] }),
    ];
    const [free, blocked] = board(all({ packets }), [], [11, 12]).top.toBuild.cards;
    expect(blocked.blockedBy).toEqual([11]);
    expect(dropStep(free, "building")).toBe("build");
    expect(dropStep(blocked, "building")).toBe("build");
  });

  it("refuses every other move", () => {
    const list = all({
      ideas: { local: [local("an-idea.md", "An idea")], issues: [] },
      packets: [packet({ file: "a-draft.md" }), packet({ file: "one.md", issue: 7 })],
    });
    const { top } = board(list, [], []);
    const idea = top.ideas.cards[0];
    const draft = /** @type {any} */ (top.toBuild.cards.find((c) => c.key === "a-draft"));
    const posted = /** @type {any} */ (top.toBuild.cards.find((c) => c.key === "one"));
    expect(draft.part?.issue).toBeNull();
    expect(posted.part?.issue).toBe(7);
    expect(dropStep(draft, "toBuild")).toBeNull();
    expect(dropStep(idea, "toBuild")).toBeNull();
    expect(dropStep(posted, "drafting")).toBeNull();
    expect(dropStep(draft, "ideas")).toBeNull();
    expect(dropStep(idea, "ideas")).toBeNull();
  });

  it("refuses a draft in Ready to Build with no issue dropped on Building", () => {
    const list = all({ packets: [packet({ file: "a-draft.md" })] });
    const draft = board(list, [], []).top.toBuild.cards[0];
    expect(draft.column).toBe("toBuild");
    expect(draft.part?.issue).toBeNull();
    expect(dropStep(draft, "building")).toBeNull();
  });

  it("refuses a Building card whose run ended without a merged PR dropped on Building", () => {
    const list = all({
      packets: [packet({ file: "one.md", issue: 7 })],
      runs: [run(7, 100)],
    });
    const card = board(list, [], []).top.building.cards[0];
    expect(card.part?.run).toBeTruthy();
    expect(nextAction(card)?.action).toBe("build");
    expect(dropStep(card, "building")).toBeNull();
  });

  it("refuses every card dropped on Ready to Merge, and a Ready to Merge card dropped anywhere", () => {
    const list = all({
      ideas: { local: [local("an-idea.md", "An idea")], issues: [] },
      packets: [
        packet({ file: "a-draft.md" }),
        packet({ file: "one.md", issue: 7 }),
        packet({ file: "two.md", issue: 8 }),
      ],
      runs: [run(8, 100)],
      prs: [pr(8, "OPEN")],
    });
    const { top } = board(list, [], []);
    const toMerge = top.toMerge.cards[0];
    expect(toMerge.column).toBe("toMerge");
    expect(top.toBuild.cards).toHaveLength(2);
    for (const card of [top.ideas.cards[0], ...top.toBuild.cards, toMerge])
      expect(dropStep(card, "toMerge")).toBeNull();
    for (const column of COLUMNS) expect(dropStep(toMerge, column)).toBeNull();
  });
});

describe("stepButton", () => {
  it("gives an idea Draft…", () => {
    const list = all({ ideas: { local: [local("an-idea.md", "An idea")], issues: [] } });
    const card = board(list, [], []).top.ideas.cards[0];
    expect(stepButton(card, [])).toEqual({ label: "Draft…", approve: false });
  });

  it("gives a draft with no issue Post…, with no Approve", () => {
    const list = all({ packets: [packet({ file: "a-draft.md" })] });
    const card = board(list, [], []).top.toBuild.cards[0];
    expect(card.column).toBe("toBuild");
    expect(stepButton(card, [])).toEqual({ label: "Post…", approve: false });
  });

  it("gives a posted packet Approve…, or Approve once its blocker is merged…", () => {
    const packets = [
      packet({ file: "s.md", issue: 11 }),
      packet({ file: "s-2.md", issue: 12, blockedBy: [11] }),
    ];
    const [free, blocked] = board(all({ packets }), [], [11, 12]).top.toBuild.cards;
    expect(stepButton(free, [])).toEqual({ label: "Approve…", approve: true });
    expect(stepPlan(free, [])).toMatchObject({ refusal: null, queue: { label: "Approve" } });
    expect(stepButton(blocked, [])).toEqual({
      label: "Approve, and build once #11 is merged…",
      approve: true,
    });
  });

  it("gives a queued packet no step button", () => {
    const list = all({ packets: [packet({ file: "one.md", issue: 7, blockedBy: [9] })] });
    const card = board(list, [], [7, 9], [queued(7, "blocked by #9")]).top.toBuild.cards[0];
    expect(nextAction(card)?.action).toBe("unqueue");
    expect(card.queued).toEqual({ approved: "2026-12-01T00:00:00Z", waiting: "blocked by #9" });
    expect(stepButton(card, [])).toBeNull();
  });

  it("gives a card with a waiting job no step button", () => {
    const jobs = [job("j1", "build", "12", "waiting", "12")];
    const { top } = board(all({ packets: siblings(), runs: [run(12, 100)] }), jobs, []);
    expect(stepButton(top.building.cards[0], jobs)).toBeNull();
  });

  it("gives a Ready to Merge card Build again…", () => {
    const list = all({
      packets: [packet({ file: "one.md", issue: 7 })],
      runs: [run(7, 100)],
      prs: [pr(7, "OPEN")],
    });
    const card = board(list, [], []).top.toMerge.cards[0];
    expect(stepButton(card, [])).toEqual({ label: "Build again…", approve: false });
  });

  it("gives a card in Drafting no step button", () => {
    const list = all({ packets: [packet({ file: "a-draft.md" })] });
    const jobs = [job("d", "draft", ".factory/ideas/a-draft.md", "running", "a-draft")];
    const card = board(list, jobs, []).top.drafting.cards[0];
    expect(stepButton(card, jobs)).toBeNull();
  });
});
