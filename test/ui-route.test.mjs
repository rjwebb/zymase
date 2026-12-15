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

  it("reads and writes the Log screen", () => {
    expect(parseRoute("#/log")).toEqual({ screen: "log" });
    expect(routeHash({ screen: "log" })).toBe("#/log");
    expect(parseRoute(routeHash({ screen: "log" }))).toEqual({ screen: "log" });
    expect(parseRoute("#/log/5")).toBeNull();
  });

  it("round-trips a bundle's ID", () => {
    const id = "0f3a9c1e-2b4d-4e6f-8a1b-3c5d7e9f1a2b";
    expect(routeHash({ screen: "bundle", key: id })).toBe(`#/bundle/${id}`);
    expect(parseRoute(`#/bundle/${id}`)).toEqual({ screen: "bundle", key: id });
  });

  it("reads #/bundles/<key> as the Bundles list with the bundle's modal open", () => {
    expect(parseRoute("#/bundles/5")).toEqual({ screen: "bundles", open: "5" });
    expect(parseRoute("#/bundles/some-idea")).toEqual({ screen: "bundles", open: "some-idea" });
    expect(routeHash({ screen: "bundles", open: "5" })).toBe("#/bundles/5");
  });

  it("reads an old bundle address's /part/<n> and ignores it, and never writes one", () => {
    expect(parseRoute("#/bundles/5/part/2")).toEqual({ screen: "bundles", open: "5" });
    expect(parseRoute("#/bundle/5/part/2")).toEqual({ screen: "bundle", key: "5" });
    expect(parseRoute("#/work/5/part/2")).toEqual({ screen: "bundles", open: "5" });
    const withPart = /** @type {any} */ ({ screen: "bundles", open: "a/b", part: 3 });
    expect(routeHash(withPart)).toBe("#/bundles/a%2Fb");
    expect(routeHash(/** @type {any} */ ({ screen: "bundle", key: "5", part: 1 }))).toBe(
      "#/bundle/5",
    );
    expect(parseRoute("#/merged/part/2")).toBeNull();
    expect(parseRoute("#/bundles/5/part/0")).toBeNull();
  });

  it("reads the old Work links as the Bundles list and the bundle's modal", () => {
    expect(parseRoute("#/work")).toEqual({ screen: "bundles" });
    expect(parseRoute("#/work/5")).toEqual({ screen: "bundles", open: "5" });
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
      { screen: "bundles", open: "a key/with ?odd# chars" },
      { screen: "bundles", open: "a key/part/2" },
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
