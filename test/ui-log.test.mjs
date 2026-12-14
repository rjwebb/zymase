// @ts-check
import { describe, expect, it } from "vitest";
import { detailText, isApproximate, logUrl, timeLabel } from "../ui/src/log.mjs";
import { dateTime } from "../ui/src/time.mjs";

/** @returns {import("../ui/src/log.mjs").LogEntry} */
const entry = (/** @type {Partial<import("../ui/src/log.mjs").LogEntry>} */ fields = {}) => ({
  id: 1,
  time: "2026-12-04T09:00:00.000Z",
  action: "post",
  via: "cli",
  bundle: null,
  issue: null,
  job: null,
  details: null,
  source: null,
  ...fields,
});

describe("logUrl", () => {
  it("puts the action and bundle filters on GET /api/log, leaving out blank ones", () => {
    expect(logUrl({})).toBe("/api/log");
    expect(logUrl({ action: " ", bundle: "" })).toBe("/api/log");
    expect(logUrl({ action: "post" })).toBe("/api/log?action=post");
    expect(logUrl({ bundle: " b1 " })).toBe("/api/log?bundle=b1");
    expect(logUrl({ action: "build-finished", bundle: "a b" })).toBe(
      "/api/log?action=build-finished&bundle=a+b",
    );
  });
});

describe("timeLabel", () => {
  it("gives the local date and time, with the exact time as the tooltip", () => {
    const e = entry();
    expect(timeLabel(e)).toEqual({
      label: dateTime(Date.parse(e.time)),
      title: "2026-12-04T09:00:00.000Z",
    });
  });

  it("marks an approximate time with a leading ~ and says why in the tooltip", () => {
    const e = entry({ via: "import", details: { approximate: true } });
    expect(isApproximate(e)).toBe(true);
    const { label, title } = timeLabel(e);
    expect(label).toBe(`~${dateTime(Date.parse(e.time))}`);
    expect(title).toMatch(/^Approximate/);
    expect(title).toContain(e.time);
  });

  it("does not mark a time whose approximate is not true", () => {
    expect(isApproximate(entry({ details: { approximate: "yes" } }))).toBe(false);
    expect(timeLabel(entry({ details: { approximate: false } })).label).not.toMatch(/^~/);
  });

  it("shows a time it cannot read as given", () => {
    expect(timeLabel(entry({ time: "not a time" })).label).toBe("not a time");
  });
});

describe("detailText", () => {
  it("is empty with no details", () => {
    expect(detailText(entry())).toBe("");
    expect(detailText(entry({ details: {} }))).toBe("");
  });

  it("gives each detail as key: value, compactly", () => {
    expect(
      detailText(
        entry({
          details: { code: 0, file: "ideas/x.md", issues: [12, 13], opts: { model: "opus" } },
        }),
      ),
    ).toBe('code: 0 · file: ideas/x.md · issues: 12, 13 · opts: {"model":"opus"}');
  });

  it("leaves out approximate and empty values", () => {
    expect(
      detailText(entry({ details: { approximate: true, from: "run", note: "", gone: null } })),
    ).toBe("from: run");
  });
});
