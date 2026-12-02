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

describe("clashKey", () => {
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
