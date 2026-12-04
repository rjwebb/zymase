// @ts-check
import { describe, expect, it } from "vitest";
import { parseRoute, routeHash } from "../ui/src/route.mjs";

describe("parseRoute and routeHash", () => {
  it("reads each screen from the hash", () => {
    expect(parseRoute("#/bundles")).toEqual({ screen: "bundles" });
    expect(parseRoute("#/merged")).toEqual({ screen: "merged" });
    expect(parseRoute("#/archived")).toEqual({ screen: "archived" });
    expect(parseRoute("#/bundle/5")).toEqual({ screen: "bundle", key: "5" });
    expect(parseRoute("#/bundle/some-idea")).toEqual({ screen: "bundle", key: "some-idea" });
    expect(parseRoute("#/job/7")).toEqual({ screen: "job", id: "7" });
  });

  it("round-trips a bundle's ID", () => {
    const id = "0f3a9c1e-2b4d-4e6f-8a1b-3c5d7e9f1a2b";
    expect(routeHash({ screen: "bundle", key: id })).toBe(`#/bundle/${id}`);
    expect(parseRoute(`#/bundle/${id}`)).toEqual({ screen: "bundle", key: id });
  });

  it("reads the old #/bundles/<key> links as the bundle's view", () => {
    expect(parseRoute("#/bundles/5")).toEqual({ screen: "bundle", key: "5" });
    expect(parseRoute("#/bundles/some-idea")).toEqual({ screen: "bundle", key: "some-idea" });
  });

  it("reads the old Work links as the Bundles list and the bundle's view", () => {
    expect(parseRoute("#/work")).toEqual({ screen: "bundles" });
    expect(parseRoute("#/work/5")).toEqual({ screen: "bundle", key: "5" });
  });

  it("answers null for an empty or unknown hash", () => {
    expect(parseRoute("")).toBeNull();
    expect(parseRoute("#")).toBeNull();
    expect(parseRoute("#/nowhere")).toBeNull();
    expect(parseRoute("#/job")).toBeNull();
    expect(parseRoute("#/bundle")).toBeNull();
    expect(parseRoute("#/merged/x")).toBeNull();
    expect(parseRoute("#/archived/x")).toBeNull();
  });

  it("answers null for the removed New job screen's old links", () => {
    expect(parseRoute("#/new")).toBeNull();
    expect(parseRoute("#/new/build?target=12")).toBeNull();
  });

  it("writes the Bundles, Merged, Archived and bundle addresses", () => {
    expect(routeHash({ screen: "bundles" })).toBe("#/bundles");
    expect(routeHash({ screen: "merged" })).toBe("#/merged");
    expect(routeHash({ screen: "archived" })).toBe("#/archived");
    expect(routeHash({ screen: "bundle", key: "5" })).toBe("#/bundle/5");
  });

  it("round-trips views, escaping keys", () => {
    for (const view of [
      { screen: "bundles" },
      { screen: "merged" },
      { screen: "archived" },
      { screen: "bundle", key: "5" },
      { screen: "bundle", key: "a key/with ?odd# chars" },
      { screen: "job", id: "12" },
    ])
      expect(parseRoute(routeHash(/** @type {any} */ (view)))).toEqual(view);
  });

  it("keeps a malformed escape as written", () => {
    expect(parseRoute("#/bundle/100%")).toEqual({ screen: "bundle", key: "100%" });
  });
});
