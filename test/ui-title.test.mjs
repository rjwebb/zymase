import { describe, expect, it } from "vitest";
import { pageTitle } from "../ui/src/title.mjs";

describe("pageTitle", () => {
  it("names the screen and GitHub's owner/name", () => {
    expect(pageTitle({ screen: "Bundles", repo: "rjwebb/bobnet", waiting: 0 })).toBe(
      "Bundles | zymase @ rjwebb/bobnet",
    );
    expect(
      pageTitle({
        screen: "show datetimes when things were created/updated",
        repo: "rjwebb/zymase",
        waiting: 0,
      }),
    ).toBe("show datetimes when things were created/updated | zymase @ rjwebb/zymase");
    expect(pageTitle({ screen: "zymase build 12", repo: "rjwebb/zymase", waiting: 0 })).toBe(
      "zymase build 12 | zymase @ rjwebb/zymase",
    );
  });

  it("names the Log screen", () => {
    expect(pageTitle({ screen: "Log", repo: "rjwebb/zymase", waiting: 0 })).toBe(
      "Log | zymase @ rjwebb/zymase",
    );
    expect(pageTitle({ screen: "Log", repo: "rjwebb/zymase", waiting: 1 })).toBe(
      "(1) Log | zymase @ rjwebb/zymase",
    );
  });

  it("names the checkout directory when GitHub's repository was not found", () => {
    expect(pageTitle({ screen: "Bundles", repo: "bobnet", waiting: 0 })).toBe(
      "Bundles | zymase @ bobnet",
    );
  });

  it("puts the waiting count in front", () => {
    expect(pageTitle({ screen: "Bundles", repo: "rjwebb/bobnet", waiting: 2 })).toBe(
      "(2) Bundles | zymase @ rjwebb/bobnet",
    );
  });

  it("leaves out the screen while it loads", () => {
    expect(pageTitle({ screen: "", repo: "rjwebb/bobnet", waiting: 0 })).toBe(
      "zymase @ rjwebb/bobnet",
    );
    expect(pageTitle({ screen: "", repo: "rjwebb/bobnet", waiting: 1 })).toBe(
      "(1) zymase @ rjwebb/bobnet",
    );
  });

  it("leaves out the repository until the server names it", () => {
    expect(pageTitle({ screen: "Bundles", repo: null, waiting: 0 })).toBe("Bundles | zymase");
    expect(pageTitle({ screen: "", repo: null, waiting: 0 })).toBe("zymase");
    expect(pageTitle({ screen: "Bundles", repo: null, waiting: 3 })).toBe("(3) Bundles | zymase");
  });
});
