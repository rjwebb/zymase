// @ts-check
import path from "node:path";
import { describe, expect, it } from "vitest";
import { clashKey, validateJob } from "../lib/ui-jobs.mjs";

const repoRoot = path.resolve("/somewhere", "checkout");

describe("validateJob", () => {
  it("resolves an idea file a draft names against repoRoot", () => {
    const checked = validateJob(
      { command: "draft", target: ".factory/ideas/add-a-dark-mode.md" },
      repoRoot,
    );
    expect(checked).toMatchObject({
      spec: {
        command: "draft",
        target: path.join(repoRoot, ".factory", "ideas", "add-a-dark-mode.md"),
      },
    });
  });

  it("passes a description or an issue number to draft as written", () => {
    expect(validateJob({ command: "draft", target: "add a dark mode" }, repoRoot)).toMatchObject({
      spec: { target: "add a dark mode" },
    });
    expect(validateJob({ command: "draft", target: "#12" }, repoRoot)).toMatchObject({
      spec: { target: "#12" },
    });
  });
});

describe("validateJob for revise", () => {
  it("resolves a draft file against repoRoot", () => {
    expect(
      validateJob(
        { command: "revise", target: ".factory/packets/some-idea.md", comment: "a comment" },
        repoRoot,
      ),
    ).toMatchObject({
      spec: {
        command: "revise",
        target: path.join(repoRoot, ".factory", "packets", "some-idea.md"),
        comment: "a comment",
      },
    });
  });

  it("passes a draft key or an issue number on as written", () => {
    for (const target of ["some-idea", "123", "#123"])
      expect(
        validateJob({ command: "revise", target, comment: "a comment" }, repoRoot),
      ).toMatchObject({ spec: { target } });
  });

  it("rejects a target that is not an issue number, draft file or key", () => {
    expect(
      validateJob({ command: "revise", target: "Not a key!", comment: "a comment" }, repoRoot),
    ).toEqual({ error: "Not an issue number, draft file or draft key." });
  });
});

describe("clashKey", () => {
  /** @param {string} target */
  const reviseKey = (target) => {
    const checked = validateJob({ command: "revise", target, comment: "a comment" }, repoRoot);
    if (!("spec" in checked)) throw new Error(checked.error);
    return clashKey(checked.spec);
  };

  it("keys a revise of a draft file or key as a draft of the same draft", () => {
    expect(reviseKey(".factory/packets/123.md")).toBe("draft:123");
    expect(reviseKey(".factory/packets/123.md")).toBe(
      clashKey({ command: "draft", target: "123", comment: "", opts: {} }),
    );
    expect(reviseKey(".factory/packets/some-idea.md")).toBe("draft:some-idea");
    expect(reviseKey("some-idea")).toBe("draft:some-idea");
    const idea = validateJob({ command: "draft", target: ".factory/ideas/some-idea.md" }, repoRoot);
    if (!("spec" in idea)) throw new Error(idea.error);
    expect(clashKey(idea.spec)).toBe("draft:some-idea");
  });

  it("keys a draft from an idea file as one from its text would be", () => {
    const checked = validateJob(
      { command: "draft", target: ".factory/ideas/add-a-dark-mode.md" },
      repoRoot,
    );
    if (!("spec" in checked)) throw new Error(checked.error);
    expect(clashKey(checked.spec)).toBe("draft:add-a-dark-mode");
    expect(clashKey({ command: "draft", target: "Add a dark mode", comment: "", opts: {} })).toBe(
      "draft:add-a-dark-mode",
    );
  });
});
