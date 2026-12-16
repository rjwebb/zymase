// @ts-check
import { describe, expect, it } from "vitest";
import { NEW_IDEA_HINT, NEW_IDEA_PROMPT, newIdeaCopy, newIdeaKey } from "../ui/src/new-idea.mjs";
import { workFields } from "../ui/src/options.mjs";

const draftBudget = () => workFields("draft").find((f) => f.name === "budget")?.value;

describe("newIdeaCopy", () => {
  it("adds and drafts when drafting starts right away", () => {
    const { button, note } = newIdeaCopy(true);
    expect(button).toBe("Add and draft");
    expect(note).toContain("Drafting");
    expect(note).toContain("GitHub issue");
    expect(note).toContain("a few minutes");
    expect(draftBudget()).toBe("10");
    expect(note).toContain(`$${draftBudget()}`);
  });

  it("offers an upload retry when the idea was already saved", () => {
    expect(newIdeaCopy(false, true).button).toBe("Retry upload");
    expect(newIdeaCopy(true, true).button).toBe("Retry upload and draft");
    expect(newIdeaCopy(true, true).note).toContain("GitHub issue");
  });

  it("only adds the idea otherwise, and says it waits in Ideas", () => {
    const { button, note } = newIdeaCopy(false);
    expect(button).toBe("Add idea");
    expect(note).toContain("Ideas");
    expect(note).toContain("nothing runs");
  });
});

describe("newIdeaKey", () => {
  it("adds on Cmd-Enter or Ctrl-Enter", () => {
    expect(newIdeaKey({ key: "Enter", metaKey: true })).toBe("add");
    expect(newIdeaKey({ key: "Enter", ctrlKey: true })).toBe("add");
  });

  it("cancels on Escape", () => {
    expect(newIdeaKey({ key: "Escape" })).toBe("cancel");
  });

  it("leaves Enter alone, and any other key", () => {
    expect(newIdeaKey({ key: "Enter" })).toBeNull();
    expect(newIdeaKey({ key: "a", metaKey: true })).toBeNull();
  });
});

describe("the prompt", () => {
  it("asks what should change, with a hint", () => {
    expect(NEW_IDEA_PROMPT).toBe("What should change?");
    expect(NEW_IDEA_HINT).toMatch(/colleague/);
  });
});
