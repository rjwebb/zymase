// @ts-check
import { describe, expect, it } from "vitest";
import { displayItems, sortJobs, toolLine } from "../ui/src/events.mjs";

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

  it("puts a waiting job's questions in front", () => {
    const items = displayItems([
      ...sequence,
      { type: "questions", questions: ["Which port?", "Which host?"] },
    ]);
    expect(items[0]).toEqual({
      kind: "questions",
      questions: ["Which port?", "Which host?"],
      pending: true,
    });
    expect(items.filter((i) => i.kind === "questions")).toHaveLength(1);
    expect(items[1]).toMatchObject({ kind: "text" });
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
