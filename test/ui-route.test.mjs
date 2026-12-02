// @ts-check
import { describe, expect, it } from "vitest";
import { parseRoute, routeHash } from "../ui/src/route.mjs";

describe("parseRoute and routeHash", () => {
  it("reads each screen from the hash", () => {
    expect(parseRoute("#/work")).toEqual({ screen: "work" });
    expect(parseRoute("#/work/some-idea")).toEqual({ screen: "work", key: "some-idea" });
    expect(parseRoute("#/job/7")).toEqual({ screen: "job", id: "7" });
    expect(parseRoute("#/new")).toEqual({ screen: "new" });
    expect(parseRoute("#/new/build?target=12")).toEqual({
      screen: "new",
      command: "build",
      target: "12",
    });
    expect(parseRoute("#/new/revise")).toEqual({ screen: "new", command: "revise" });
  });

  it("answers null for an empty or unknown hash, and New job for an unknown command", () => {
    expect(parseRoute("")).toBeNull();
    expect(parseRoute("#")).toBeNull();
    expect(parseRoute("#/nowhere")).toBeNull();
    expect(parseRoute("#/job")).toBeNull();
    expect(parseRoute("#/new/rm")).toEqual({ screen: "new" });
  });

  it("round-trips views, escaping keys and targets", () => {
    for (const view of [
      { screen: "work" },
      { screen: "work", key: "a key/with ?odd# chars" },
      { screen: "job", id: "12" },
      { screen: "new" },
      { screen: "new", command: "check" },
      { screen: "new", command: "post", target: ".factory/packets/12 & 13.md" },
    ])
      expect(parseRoute(routeHash(/** @type {any} */ (view)))).toEqual(view);
  });

  it("keeps a malformed escape as written", () => {
    expect(parseRoute("#/work/100%")).toEqual({ screen: "work", key: "100%" });
  });
});
