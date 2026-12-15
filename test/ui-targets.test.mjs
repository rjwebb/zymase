// @ts-check
import { describe, expect, it } from "vitest";
import { reviseTarget } from "../ui/src/targets.mjs";

describe("reviseTarget", () => {
  it("names a draft by its own file's key, a sibling's suffix kept", () => {
    expect(reviseTarget("123.md")).toBe("123");
    expect(reviseTarget("123-2.md")).toBe("123-2");
    expect(reviseTarget("some-idea-2.md")).toBe("some-idea-2");
  });
});
