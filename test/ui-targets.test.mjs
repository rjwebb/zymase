// @ts-check
import { describe, expect, it } from "vitest";
import { reviseTarget } from "../ui/src/targets.mjs";

describe("reviseTarget", () => {
  it("names a draft by its first part's issue number or key", () => {
    expect(reviseTarget("123.md")).toBe("123");
    expect(reviseTarget("123-2.md", 2)).toBe("123");
    expect(reviseTarget("some-idea-2.md", 2)).toBe("some-idea");
  });
});
