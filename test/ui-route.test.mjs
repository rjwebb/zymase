// @ts-check
import { describe, expect, it } from "vitest";
import { parseRoute, routeHash } from "../ui/src/route.mjs";

describe("parseRoute and routeHash", () => {
  it("reads each screen from the hash", () => {
    expect(parseRoute("#/bundles")).toEqual({ screen: "bundles" });
    expect(parseRoute("#/bundles/5")).toEqual({ screen: "bundles", key: "5" });
    expect(parseRoute("#/bundles/some-idea")).toEqual({ screen: "bundles", key: "some-idea" });
    expect(parseRoute("#/job/7")).toEqual({ screen: "job", id: "7" });
  });

  it("round-trips a bundle's ID", () => {
    const id = "0f3a9c1e-2b4d-4e6f-8a1b-3c5d7e9f1a2b";
    expect(routeHash({ screen: "bundles", key: id })).toBe(`#/bundles/${id}`);
    expect(parseRoute(`#/bundles/${id}`)).toEqual({ screen: "bundles", key: id });
  });

  it("reads the old Work links as the Bundles screen", () => {
    expect(parseRoute("#/work")).toEqual({ screen: "bundles" });
    expect(parseRoute("#/work/5")).toEqual({ screen: "bundles", key: "5" });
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

  it("writes the Bundles addresses", () => {
    expect(routeHash({ screen: "bundles" })).toBe("#/bundles");
    expect(routeHash({ screen: "bundles", key: "5" })).toBe("#/bundles/5");
  });

  it("round-trips views, escaping keys", () => {
    for (const view of [
      { screen: "bundles" },
      { screen: "bundles", key: "5" },
      { screen: "bundles", key: "a key/with ?odd# chars" },
      { screen: "job", id: "12" },
    ])
      expect(parseRoute(routeHash(/** @type {any} */ (view)))).toEqual(view);
  });

  it("keeps a malformed escape as written", () => {
    expect(parseRoute("#/bundles/100%")).toEqual({ screen: "bundles", key: "100%" });
  });
});
