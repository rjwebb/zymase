// @ts-check
import { describe, expect, it } from "vitest";
import { displayItems, isAtBottom, jumpLabel, sortJobs, toolLine } from "../ui/src/events.mjs";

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
      { kind: "result", cost: 0.42, subtype: "success" },
    ]);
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
