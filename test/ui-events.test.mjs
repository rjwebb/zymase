// @ts-check
import { describe, expect, it } from "vitest";
import {
  displayItems,
  isAtBottom,
  jumpLabel,
  latestDraft,
  sortJobs,
  steps,
  stepText,
  toolLine,
} from "../ui/src/events.mjs";

/** A recorded stream-json sequence, as a job's `session` events. */
const sequence = [
  {
    type: "session",
    event: {
      type: "assistant",
      message: { content: [{ type: "text", text: "Reading the code first." }] },
    },
  },
  {
    type: "session",
    event: {
      type: "assistant",
      message: {
        content: [{ type: "tool_use", id: "tu1", name: "Bash", input: { command: "pnpm test" } }],
      },
    },
  },
  {
    type: "session",
    event: {
      type: "user",
      message: {
        content: [{ type: "tool_result", tool_use_id: "tu1", content: "1 passed" }],
      },
    },
  },
  {
    type: "session",
    event: { type: "result", subtype: "success", total_cost_usd: 0.42 },
  },
];

describe("latestDraft", () => {
  const first = { type: "draft", drafts: [{ title: "On", text: "# On\n" }], at: 1 };
  const second = { type: "draft", drafts: [{ title: "One", text: "# One\n" }], at: 2 };

  it("is the last draft event's drafts, or null when there is none", () => {
    expect(latestDraft([])).toBeNull();
    expect(latestDraft(sequence)).toBeNull();
    // The job view's events may have gaps.
    expect(latestDraft([first, undefined, second, ...sequence])).toBe(second.drafts);
  });

  it("shows no item or step for a draft event", () => {
    expect(displayItems([first, ...sequence, second])).toEqual(displayItems(sequence));
    expect(steps([first, ...sequence, second], { startedAt: 0 })).toEqual(
      steps(sequence, { startedAt: 0 }),
    );
  });
});

describe("displayItems", () => {
  it("turns a stream-json sequence into prose, tool lines with results, and the cost", () => {
    expect(displayItems(sequence)).toEqual([
      { kind: "text", text: "Reading the code first." },
      {
        kind: "tool",
        id: "tu1",
        name: "Bash",
        line: "Bash pnpm test",
        input: { command: "pnpm test" },
        result: "1 passed",
        isError: false,
      },
      { kind: "result", cost: 0.42, total: 0.42, subtype: "success" },
    ]);
  });

  it("gives each result its turn's own cost, the difference from its session's previous total", () => {
    const items = displayItems([
      { type: "session", event: { type: "result", session_id: "s1", total_cost_usd: 1.7969016 } },
      { type: "session", event: { type: "result", session_id: "s1", total_cost_usd: 1.9977742 } },
    ]);
    expect(items).toHaveLength(2);
    expect(items[0].cost).toBeCloseTo(1.7969016, 7);
    expect(items[0].total).toBeCloseTo(1.7969016, 7);
    expect(items[1].cost).toBeCloseTo(0.2008726, 7);
    expect(items[1].total).toBeCloseTo(1.9977742, 7);
  });

  it("keeps out, err and exit lines in order", () => {
    expect(
      displayItems([
        { type: "out", text: "draft: .factory/packets/7.md" },
        { type: "err", text: "drafting #7" },
        { type: "exit", code: 0 },
      ]),
    ).toEqual([
      { kind: "out", text: "draft: .factory/packets/7.md" },
      { kind: "err", text: "drafting #7" },
      { kind: "exit", code: 0 },
    ]);
  });

  it("puts a waiting job's questions last", () => {
    const items = displayItems([
      ...sequence,
      { type: "questions", questions: ["Which port?", "Which host?"] },
    ]);
    expect(items.at(-1)).toEqual({
      kind: "questions",
      questions: ["Which port?", "Which host?"],
      pending: true,
    });
    expect(items.filter((i) => i.kind === "questions")).toHaveLength(1);
    expect(items.at(-2)).toMatchObject({ kind: "result" });
  });

  it("puts a pending confirm after the output that follows it", () => {
    expect(
      displayItems([
        { type: "confirm", question: "keep the 2 packets?", fallback: true },
        { type: "out", text: "waiting" },
      ]),
    ).toEqual([
      { kind: "out", text: "waiting" },
      { kind: "confirm", question: "keep the 2 packets?", fallback: true, pending: true },
    ]);
  });

  it("leaves answered questions in place", () => {
    const items = displayItems([
      { type: "confirm", question: "keep the 2 packets?", fallback: true },
      { type: "answered", confirm: true },
      { type: "out", text: "done" },
    ]);
    expect(items).toEqual([
      {
        kind: "confirm",
        question: "keep the 2 packets?",
        fallback: true,
        pending: false,
        answer: true,
      },
      { kind: "out", text: "done" },
    ]);
  });
});

describe("isAtBottom", () => {
  it("is true at the end of the pane", () => {
    expect(isAtBottom({ scrollTop: 600, scrollHeight: 1000, clientHeight: 400 })).toBe(true);
  });
  it("is true within the slack of the end", () => {
    expect(isAtBottom({ scrollTop: 580, scrollHeight: 1000, clientHeight: 400 })).toBe(true);
  });
  it("is false when scrolled up further than the slack", () => {
    expect(isAtBottom({ scrollTop: 500, scrollHeight: 1000, clientHeight: 400 })).toBe(false);
  });
  it("is true when the content is shorter than the pane", () => {
    expect(isAtBottom({ scrollTop: 0, scrollHeight: 300, clientHeight: 400 })).toBe(true);
    expect(isAtBottom({ scrollTop: 0, scrollHeight: 400, clientHeight: 400 })).toBe(true);
  });
});

describe("jumpLabel", () => {
  it("counts the new items", () => {
    expect(jumpLabel(0)).toBe("Jump to latest");
    expect(jumpLabel(1)).toBe("Jump to latest (1 new line)");
    expect(jumpLabel(12)).toBe("Jump to latest (12 new lines)");
  });
  it("names a waiting question", () => {
    expect(jumpLabel(0, true)).toBe("Jump to latest: a question is waiting");
    expect(jumpLabel(3, true)).toBe("Jump to latest: a question is waiting (3 new lines)");
  });
});

describe("toolLine", () => {
  it("names the tool and its command, file or pattern, as the terminal does", () => {
    expect(toolLine({ name: "Read", input: { file_path: "lib/x.mjs" } })).toBe("Read lib/x.mjs");
    expect(toolLine({ name: "Grep", input: { pattern: "foo" } })).toBe("Grep foo");
    expect(toolLine({ name: "TodoWrite", input: {} })).toBe("TodoWrite");
  });
});

describe("sortJobs", () => {
  it("puts waiting jobs first, then running, then finished, newest first in each", () => {
    const jobs = [
      { id: "1", state: "done", startedAt: 1 },
      { id: "2", state: "running", startedAt: 2 },
      { id: "3", state: "waiting", startedAt: 3 },
      { id: "4", state: "running", startedAt: 4 },
      { id: "5", state: "done", startedAt: 5 },
    ];
    expect(sortJobs(jobs).map((j) => j.id)).toEqual(["3", "4", "2", "5", "1"]);
  });
});

describe("displayItems for a stopped job", () => {
  it("marks a question the job was stopped on, and no longer pending", () => {
    const items = displayItems([
      { type: "questions", questions: ["First?"] },
      { type: "err", text: "stopping the job" },
      { type: "answered", stopped: true },
      { type: "exit", code: 130 },
    ]);
    expect(items[0]).toMatchObject({ kind: "questions", pending: false, stopped: true });
    expect(items.at(-1)).toEqual({ kind: "exit", code: 130 });
  });
});

describe("steps", () => {
  /** A recorded job: an init, thinking, a Read, a Grep, a printed line and the exit, each with its time. */
  const recorded = [
    { type: "session", event: { type: "system", subtype: "init", cwd: "/w" }, at: 1000 },
    {
      type: "session",
      event: { type: "assistant", message: { content: [{ type: "thinking", thinking: "hmm" }] } },
      at: 2000,
    },
    {
      type: "session",
      event: {
        type: "assistant",
        message: {
          content: [
            { type: "tool_use", id: "r1", name: "Read", input: { file_path: "/w/lib/packet.mjs" } },
          ],
        },
      },
      at: 3000,
    },
    {
      type: "session",
      event: {
        type: "user",
        message: { content: [{ type: "tool_result", tool_use_id: "r1", content: "code" }] },
      },
      at: 4000,
    },
    {
      type: "session",
      event: {
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "g1",
              name: "Grep",
              input: { pattern: "SECTION_ORDER", path: "/w/lib" },
            },
          ],
        },
      },
      at: 65000,
    },
    { type: "out", text: "checking", at: 70000 },
    { type: "exit", code: 0, at: 80000 },
  ];

  it("words each tool call, thinking, line and exit, with offsets from the start", () => {
    const got = steps(recorded, { startedAt: 500 });
    expect(got.map((s) => [s.kind, s.text, s.at, s.offset])).toEqual([
      ["thinking", "Thinking", 2000, 1500],
      ["tool", "Read lib/packet.mjs", 3000, 2500],
      ["tool", 'Searched "SECTION_ORDER" in lib', 65000, 64500],
      ["out", "checking", 70000, 69500],
      ["exit", "Exited with 0", 80000, 79500],
    ]);
    expect(got[1]).toMatchObject({ pending: false, result: "code", failed: false });
  });

  it("keeps a tool pending until its result arrives, and marks an error result failed", () => {
    expect(steps(recorded.slice(0, 5), { startedAt: 0 }).at(-1)).toMatchObject({
      kind: "tool",
      pending: true,
    });
    const failed = steps(
      [
        ...recorded.slice(0, 5),
        {
          type: "session",
          event: {
            type: "user",
            message: {
              content: [{ type: "tool_result", tool_use_id: "g1", content: "bad", is_error: true }],
            },
          },
          at: 66000,
        },
      ],
      { startedAt: 0 },
    );
    expect(failed.at(-1)).toMatchObject({ pending: false, failed: true, result: "bad" });
  });

  it("shows prose, printed lines, a turn's cost and the exit", () => {
    const got = steps(
      [
        {
          type: "session",
          event: { type: "assistant", message: { content: [{ type: "text", text: "Looking." }] } },
          at: 10,
        },
        { type: "session", event: { type: "result", total_cost_usd: 0.42 }, at: 20 },
        { type: "out", text: "posted #12", at: 30 },
        { type: "err", text: "warning", at: 40 },
        { type: "exit", code: 1, at: 50 },
      ],
      { startedAt: 0 },
    );
    expect(got.map((s) => [s.kind, s.text, s.offset])).toEqual([
      ["text", "Looking.", 10],
      ["result", "Session turn ended: $0.42", 20],
      ["out", "posted #12", 30],
      ["err", "warning", 40],
      ["exit", "Exited with 1", 50],
    ]);
  });

  it("shows each turn's own cost, the difference from its session's previous total", () => {
    const got = steps(
      [
        { type: "session", event: { type: "result", session_id: "s1", total_cost_usd: 1.7969016 } },
        { type: "session", event: { type: "result", session_id: "s1", total_cost_usd: 1.9977742 } },
      ],
      { startedAt: 0 },
    );
    expect(got.map((s) => s.text)).toEqual([
      "Session turn ended: $1.80",
      "Session turn ended: $0.20",
    ]);
  });

  it("keeps a result repeating its session's total as a $0.00 step", () => {
    const result = {
      type: "session",
      event: { type: "result", session_id: "s1", total_cost_usd: 17.703973 },
    };
    const got = steps([result, result, result], { startedAt: 0 });
    expect(got.map((s) => s.text)).toEqual([
      "Session turn ended: $17.70",
      "Session turn ended: $0.00",
      "Session turn ended: $0.00",
    ]);
  });

  it("puts a pending question last, and an answered one where it was asked", () => {
    const pending = steps(
      [
        { type: "questions", questions: ["First?"], at: 10 },
        { type: "out", text: "waiting", at: 20 },
      ],
      { startedAt: 0 },
    );
    expect(pending.map((s) => s.kind)).toEqual(["out", "questions"]);
    expect(pending.at(-1)).toMatchObject({ pending: true, questions: ["First?"], offset: 10 });

    const answered = steps(
      [
        { type: "confirm", question: "Post it?", fallback: true, at: 10 },
        { type: "answered", confirm: false, at: 15 },
        { type: "out", text: "not posted", at: 20 },
      ],
      { startedAt: 0 },
    );
    expect(answered.map((s) => s.kind)).toEqual(["confirm", "out"]);
    expect(answered[0]).toMatchObject({ pending: false, answer: false, text: "Post it?" });
  });
});

describe("stepText", () => {
  /**
   * @param {string} name
   * @param {Record<string, any>} input
   */
  const t = (name, input) => stepText({ type: "tool_use", name, input }, "/w");

  it("words each tool in plain words, with paths relative to the session's directory", () => {
    expect(t("Read", { file_path: "/w/lib/a.mjs" })).toBe("Read lib/a.mjs");
    expect(t("Edit", { file_path: "/w/lib/a.mjs" })).toBe("Edited lib/a.mjs");
    expect(t("MultiEdit", { file_path: "/w/b.md" })).toBe("Edited b.md");
    expect(t("Write", { file_path: "/elsewhere/c.md" })).toBe("Wrote /elsewhere/c.md");
    expect(t("Grep", { pattern: "foo", path: "/w/lib" })).toBe('Searched "foo" in lib');
    expect(t("Grep", { pattern: "foo" })).toBe('Searched "foo" in the checkout');
    expect(t("Grep", { pattern: "foo", path: "/w" })).toBe('Searched "foo" in the checkout');
    expect(t("Glob", { pattern: "**/*.mjs" })).toBe("Listed **/*.mjs");
    expect(t("Bash", { command: "pnpm test\necho done" })).toBe("Ran pnpm test");
    expect(t("Bash", { command: "x".repeat(300) })).toBe(`Ran ${"x".repeat(200)}`);
    expect(t("TodoWrite", {})).toBe("TodoWrite");
    expect(t("WebFetch", { file_path: "/w/d.txt" })).toBe("WebFetch d.txt");
    expect(stepText({ type: "thinking" }, "/w")).toBe("Thinking");
  });

  it("leaves paths as given without a session directory", () => {
    expect(stepText({ type: "tool_use", name: "Read", input: { file_path: "/w/a" } })).toBe(
      "Read /w/a",
    );
  });
});
