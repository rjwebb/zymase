// @ts-check
import { describe, expect, it } from "vitest";
import { parseRoute, routeHash } from "../ui/src/route.mjs";

describe("parseRoute and routeHash", () => {
  it("reads each screen from the hash", () => {
    expect(parseRoute("#/work")).toEqual({ screen: "work" });
    expect(parseRoute("#/work/some-idea")).toEqual({ screen: "work", key: "some-idea" });
    expect(parseRoute("#/job/7")).toEqual({ screen: "job", id: "7" });
  });

  it("answers null for an empty or unknown hash", () => {
    expect(parseRoute("")).toBeNull();
    expect(parseRoute("#")).toBeNull();
    expect(parseRoute("#/nowhere")).toBeNull();
    expect(parseRoute("#/job")).toBeNull();
  });

  it("answers null for the removed New job screen's old links", () => {
    expect(parseRoute("#/new")).toBeNull();
    expect(parseRoute("#/new/build?target=12")).toBeNull();
  });

  it("round-trips views, escaping keys", () => {
    for (const view of [
      { screen: "work" },
      { screen: "work", key: "a key/with ?odd# chars" },
      { screen: "job", id: "12" },
    ])
      expect(parseRoute(routeHash(/** @type {any} */ (view)))).toEqual(view);
  });

  it("keeps a malformed escape as written", () => {
    expect(parseRoute("#/work/100%")).toEqual({ screen: "work", key: "100%" });
  });
});
