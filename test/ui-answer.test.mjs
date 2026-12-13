// @ts-check
import { describe, expect, it } from "vitest";
import {
  answerLabel,
  drawerTitle,
  firstWaiting,
  questionOptions,
  questionsWording,
  recentSteps,
  splitReason,
  withOption,
} from "../ui/src/answer.mjs";

describe("questionsWording", () => {
  it("asks brainstorm's questions as open ones, with a button to end it", () => {
    const brainstorm = questionsWording("brainstorm");
    expect(brainstorm).toEqual({
      note: "An empty answer skips the question. Brainstorm keeps asking until you end it.",
      options: false,
      end: "End and write the idea",
    });
    expect(brainstorm.note).not.toMatch(/guess/);
  });

  it("leaves draft's and revise's questions as they were", () => {
    for (const command of ["draft", "revise"])
      expect(questionsWording(command)).toEqual({
        note: "An empty answer keeps the draft's guess.",
        options: true,
        end: null,
      });
  });
});

const labels = (/** @type {string} */ q) => questionOptions(q).map((o) => o.label);

describe("questionOptions", () => {
  it("reads lettered choices, leaving out the draft's assumption", () => {
    const q = "Keep the old flag? (a) keep it, (b) drop it (the draft assumes (a))";
    expect(labels(q)).toEqual(["a", "b"]);
    expect(questionOptions(q)).toEqual([
      { label: "a", text: "keep it" },
      { label: "b", text: "drop it" },
    ]);
  });

  it("reads three lettered choices joined by or", () => {
    const q = "Which file? (a) lib/a.mjs, (b) lib/b.mjs, or (c) a new one? (the draft assumes (c))";
    expect(questionOptions(q)).toEqual([
      { label: "a", text: "lib/a.mjs" },
      { label: "b", text: "lib/b.mjs" },
      { label: "c", text: "a new one" },
    ]);
  });

  it("reads numbered choices, as 1. or (1)", () => {
    expect(labels("Where? 1. the README, 2. the CHANGELOG (the draft assumes 1)")).toEqual([
      "1",
      "2",
    ]);
    expect(questionOptions("Where? (1) the README; (2) the CHANGELOG")).toEqual([
      { label: "1", text: "the README" },
      { label: "2", text: "the CHANGELOG" },
    ]);
  });

  it("gives yes and no for a yes/no question the draft assumes an answer to", () => {
    expect(labels("Should it also log? (the draft assumes yes)")).toEqual(["yes", "no"]);
    expect(labels("Should it also log? (the draft assumes no).")).toEqual(["yes", "no"]);
  });

  it("gives nothing for a question with no choices", () => {
    expect(questionOptions("What should the button say?")).toEqual([]);
    expect(questionOptions("What name? (the draft assumes `answer.mjs`)")).toEqual([]);
    expect(questionOptions("Only (a) one choice here")).toEqual([]);
  });
});

describe("withOption", () => {
  it("puts the label at the start of an empty answer", () => {
    expect(withOption("", "b")).toBe("b");
    expect(withOption("  ", "yes")).toBe("yes");
  });

  it("replaces a label already at the start, keeping the comment after it", () => {
    expect(withOption("a", "b")).toBe("b");
    expect(withOption("a, but only for one release", "b")).toBe("b, but only for one release");
    expect(withOption("(a) but keep the flag", "b")).toBe("b but keep the flag");
    expect(withOption("1. the README", "2")).toBe("2. the README");
    expect(withOption("yes, and log it", "no")).toBe("no, and log it");
  });

  it("puts the label before a comment that starts with no label", () => {
    expect(withOption("keep the flag", "b")).toBe("b, keep the flag");
    expect(withOption("a good idea", "b")).toBe("b, a good idea");
  });
});

describe("answerLabel", () => {
  it("counts the questions", () => {
    expect(answerLabel({ pending: { kind: "questions", questions: ["x", "y", "z"] } })).toBe(
      "Answer 3 questions",
    );
    expect(answerLabel({ pending: { kind: "questions", questions: ["x"] } })).toBe(
      "Answer 1 question",
    );
  });

  it("counts a confirm as one question", () => {
    expect(
      answerLabel({ pending: { kind: "confirm", question: "Keep it?", fallback: true } }),
    ).toBe("Answer 1 question");
  });

  it("says Answer when the job's questions are not known", () => {
    expect(answerLabel({ pending: null })).toBe("Answer");
    expect(answerLabel({})).toBe("Answer");
  });
});

describe("drawerTitle", () => {
  const bundle = (/** @type {number} */ n) => ({
    key: "k",
    idea: { title: "Answer in a drawer" },
    parts: Array.from({ length: n }, (_, i) => ({ part: i + 1 })),
  });

  it("names the part of a bundle of two or more parts", () => {
    const b = bundle(4);
    expect(drawerTitle({ command: "revise" }, { bundle: b, part: b.parts[2] })).toBe(
      "Revise part 3",
    );
  });

  it("names the bundle when it has one part, or the card has none", () => {
    const one = bundle(1);
    expect(drawerTitle({ command: "build" }, { bundle: one, part: one.parts[0] })).toBe(
      "Build Answer in a drawer",
    );
    expect(drawerTitle({ command: "draft" }, { bundle: bundle(3), part: null })).toBe(
      "Draft Answer in a drawer",
    );
  });

  it("names the job's target when there is no card", () => {
    expect(drawerTitle({ command: "draft", target: ".factory/ideas/x.md" }, null)).toBe(
      "Draft .factory/ideas/x.md",
    );
  });
});

describe("firstWaiting", () => {
  const job = (
    /** @type {string} */ id,
    /** @type {string} */ state,
    /** @type {number | null} */ waitingSince,
    startedAt = 0,
  ) => ({ id, state, waitingSince, startedAt });

  it("picks the waiting job that has waited longest", () => {
    const jobs = [
      job("a", "waiting", 300, 1),
      job("b", "running", null, 0),
      job("c", "waiting", 100, 5),
      job("d", "waiting", 200, 2),
      job("e", "done", null, 0),
    ];
    expect(firstWaiting(jobs)?.id).toBe("c");
  });

  it("breaks a tie by the job's start", () => {
    const jobs = [job("a", "waiting", 100, 9), job("b", "waiting", 100, 3)];
    expect(firstWaiting(jobs)?.id).toBe("b");
  });

  it("puts a waiting job with no waitingSince last", () => {
    const jobs = [job("a", "waiting", null, 0), job("b", "waiting", 500, 9)];
    expect(firstWaiting(jobs)?.id).toBe("b");
  });

  it("gives null when no job waits", () => {
    expect(firstWaiting([job("a", "running", null)])).toBeNull();
    expect(firstWaiting([])).toBeNull();
  });
});

describe("recentSteps", () => {
  it("keeps the last n prose and tool items", () => {
    const items = [
      { kind: "text", text: "one" },
      { kind: "out", text: "printed" },
      { kind: "tool", line: "Read a" },
      { kind: "result", cost: 1 },
      { kind: "text", text: "two" },
      { kind: "tool", line: "Grep b" },
      { kind: "questions", questions: ["q"], pending: true },
    ];
    expect(recentSteps(items, 3)).toEqual([
      { kind: "tool", line: "Read a" },
      { kind: "text", text: "two" },
      { kind: "tool", line: "Grep b" },
    ]);
    expect(recentSteps(items).length).toBe(4);
    expect(recentSteps([], 10)).toEqual([]);
  });
});

describe("splitReason", () => {
  it("reads the reason draft printed before asking to keep the split", () => {
    const items = [
      { kind: "text", text: "Drafting." },
      { kind: "out", text: "part 1 of 2: .factory/packets/x.md" },
      { kind: "out", text: "the session splits the issue into 2 packets: each merges on its own" },
    ];
    expect(splitReason(items)).toBe("each merges on its own");
  });

  it("answers the last reason printed, and nothing when there is none", () => {
    expect(
      splitReason([
        { kind: "out", text: "the session splits #4 into 3 packets: first" },
        { kind: "out", text: "the session splits #4 into 2 packets: second" },
      ]),
    ).toBe("second");
    expect(splitReason([{ kind: "out", text: "the session splits #4 into 2 packets" }])).toBe("");
    expect(
      splitReason([{ kind: "text", text: "the session splits #4 into 2 packets: prose" }]),
    ).toBe("");
  });
});
